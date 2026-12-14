//! Local CPU inference for liudev/roberta-multilabel-28-3-classes.
//!
//! Load once on a worker thread. The caller selects context, splits targets,
//! and owns the model's lifetime. No downloads, global settings or TTS policy.
//!
//! ```no_run
//! use castglean_emotion::{Classifier, Input};
//! # fn main() -> Result<(), castglean_emotion::Error> {
//! let model = Classifier::load("local-model")?;
//! let result = model.predict(Input { context: "她等了十年。", text: "你来了。" })?;
//! for (label, score) in result.emotions() {
//!     println!("{label}: {score:.3}");
//! }
//! # Ok(()) }
//! ```
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod files;
mod model;
mod prediction;
mod tokens;

pub use files::{FILES, MODEL_ID, ModelFile, REVISION};
pub use model::Classifier;
pub use prediction::{EMOTION_COUNT, LABELS, Prediction};

/// Token budget including `[CLS]` and two `[SEP]` tokens.
pub const MAX_TOKENS: usize = 256;
/// Maximum number of pairs evaluated in a single forward pass.
pub const MAX_BATCH: usize = 8;

/// A target paragraph paired with its preceding context.
#[derive(Clone, Copy)]
pub struct Input<'a> {
    /// Earlier paragraphs in reading order. May be empty. Pass a bounded
    /// window: context is tokenized before the oldest tokens are discarded.
    pub context: &'a str,
    /// Text to classify. The target is never silently truncated.
    pub text: &'a str,
}

/// Loading and inference failures. Input indexes are zero based.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A required local file could not be read.
    #[error("cannot read {0}: {1}")]
    Read(&'static str, #[source] std::io::Error),
    /// The file does not match the supported snapshot.
    #[error("model resource mismatch: {0}")]
    Resource(&'static str),
    /// At least one and at most MAX_BATCH pairs are required.
    #[error("batch size must be 1..={MAX_BATCH}")]
    BatchSize,
    /// Empty or contains no tokens after normalization.
    #[error("empty target at input {0}")]
    Empty(usize),
    /// Caller must re-split the target.
    #[error("target at input {0} exceeds the token budget")]
    TooLong(usize),
    /// Tokenizer error, without exposing the input text.
    #[error("tokenization failed at input {0}")]
    Tokenize(usize),
    /// Backend failure.
    #[error("CPU inference: {0}")]
    Inference(#[from] candle_core::Error),
    /// Output was malformed or non-finite.
    #[error("invalid classification output")]
    Output,
}

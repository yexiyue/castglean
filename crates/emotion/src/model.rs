use std::path::Path;

use candle_core::{DType, Device, Module};
use candle_nn::{Linear, VarBuilder, linear, ops::sigmoid};
use candle_transformers::models::bert::{BertModel, Config};
use tokenizers::Tokenizer;

use crate::{
    Error, FILES, Input, LABELS, MAX_BATCH, Prediction,
    tokens::{self, Pair},
};

/// Reusable CPU FP32 model. The library does not configure global thread pools.
pub struct Classifier {
    tokenizer: Tokenizer,
    encoder: BertModel,
    pooler: Linear,
    classifier: Linear,
}

impl Classifier {
    /// Verify and load config.json, tokenizer.json and model.safetensors from
    /// a local snapshot of [crate::MODEL_ID] at [crate::REVISION].
    pub fn load(dir: impl AsRef<Path>) -> Result<Self, Error> {
        let paths = FILES.map(|file| dir.as_ref().join(file.name));
        Self::load_files(paths.each_ref().map(|p| p.as_path()))
    }

    /// Load the host-resolved blob paths in [FILES] order (config, tokenizer,
    /// weights). No common directory or filename convention is required.
    pub fn load_files(paths: [&Path; FILES.len()]) -> Result<Self, Error> {
        let [config_file, tokenizer_file, weights_file] = FILES;
        let [config_path, tokenizer_path, weights_path] = paths;
        let config: Config = serde_json::from_slice(&config_file.read(config_path)?)
            .map_err(|_| Error::Resource(config_file.name))?;
        let tokenizer = Tokenizer::from_bytes(tokenizer_file.read(tokenizer_path)?)
            .map_err(|_| Error::Resource(tokenizer_file.name))?;
        let weights = weights_file.read(weights_path)?;
        let vb = VarBuilder::from_buffered_safetensors(weights, DType::F32, &Device::Cpu)?
            .rename_f(|k| {
                k.replace("LayerNorm.weight", "LayerNorm.gamma")
                    .replace("LayerNorm.bias", "LayerNorm.beta")
            });
        let hidden = config.hidden_size;
        Ok(Self {
            tokenizer,
            encoder: BertModel::load(vb.pp("bert"), &config)?,
            pooler: linear(hidden, hidden, vb.pp("bert.pooler.dense"))?,
            classifier: linear(hidden, LABELS.len(), vb.pp("classifier"))?,
        })
    }

    /// Classify a single target with the same semantics as a one-item batch.
    pub fn predict(&self, input: Input<'_>) -> Result<Prediction, Error> {
        self.predict_batch(&[input])?.pop().ok_or(Error::Output)
    }

    /// Classify 1..=[crate::MAX_BATCH] pairs in order. Reject the whole batch
    /// if any input fails. Group similar lengths to minimize padding.
    pub fn predict_batch(&self, inputs: &[Input<'_>]) -> Result<Vec<Prediction>, Error> {
        if !(1..=MAX_BATCH).contains(&inputs.len()) {
            return Err(Error::BatchSize);
        }
        let pairs = inputs
            .iter()
            .enumerate()
            .map(|(i, &input)| Pair::encode(&self.tokenizer, input, i))
            .collect::<Result<Vec<_>, _>>()?;
        let batch = tokens::tensors(&pairs)?;
        let hidden = self
            .encoder
            .forward(&batch.ids, &batch.types, Some(&batch.mask))?;
        let cls = hidden.narrow(1, 0, 1)?.squeeze(1)?.contiguous()?;
        let pooled = self.pooler.forward(&cls)?.tanh()?;
        let scores = sigmoid(&self.classifier.forward(&pooled)?)?.to_vec2::<f32>()?;
        if scores.len() != pairs.len() {
            return Err(Error::Output);
        }
        scores
            .into_iter()
            .zip(pairs)
            .map(|(row, pair)| Prediction::new(row, pair.len()))
            .collect()
    }
}

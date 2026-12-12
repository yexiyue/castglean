//! Usage: measure MODEL_DIR INPUT_JSON BATCH ROUNDS [SCORES_JSON]
//! The input is a nonempty JSON array of { "context": "...", "text": "..." }.
use std::{env, error::Error, fs, time::Instant};

use castglean_emotion::{Classifier, Input, MAX_BATCH};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
struct Sample {
    context: String,
    text: String,
}

impl Sample {
    fn input(&self) -> Input<'_> {
        Input {
            context: &self.context,
            text: &self.text,
        }
    }
}

fn elapsed_ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1_000.0
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if !(4..=5).contains(&args.len()) {
        return Err("usage: measure MODEL_DIR INPUT_JSON BATCH ROUNDS [SCORES_JSON]".into());
    }
    let batch: usize = args[2].to_string_lossy().parse()?;
    let rounds: usize = args[3].to_string_lossy().parse()?;
    if !(1..=MAX_BATCH).contains(&batch) || rounds == 0 {
        return Err(format!("batch must be 1..={MAX_BATCH} and rounds must be positive").into());
    }
    let samples: Vec<Sample> =
        serde_json::from_slice(&fs::read(&args[1])?).map_err(|_| "invalid input JSON")?;
    let first = samples.first().ok_or("empty input")?;
    let inputs: Vec<_> = samples.iter().map(Sample::input).collect();

    let start = Instant::now();
    let model = Classifier::load(&args[0])?;
    let load_ms = elapsed_ms(start);
    let start = Instant::now();
    let _first = model.predict(first.input())?;
    let first_ms = elapsed_ms(start);

    let run = || -> Result<_, Box<dyn Error>> {
        let mut predictions = Vec::with_capacity(inputs.len());
        let start = Instant::now();
        for chunk in inputs.chunks(batch) {
            predictions.extend(model.predict_batch(chunk)?);
        }
        let ms = elapsed_ms(start);
        if predictions.len() != inputs.len() {
            return Err("prediction count mismatch".into());
        }
        Ok((predictions, ms))
    };

    let (reference, warmup_ms) = run()?;
    let tokens: usize = reference.iter().map(|p| p.tokens()).sum();
    let mut round_ms = Vec::new();
    for _ in 0..rounds {
        let (predictions, ms) = run()?;
        for (a, b) in reference.iter().zip(&predictions) {
            if a.tokens() != b.tokens()
                || a.scores().map(f32::to_bits) != b.scores().map(f32::to_bits)
            {
                return Err("output changed between warmup and timed pass".into());
            }
        }
        round_ms.push(ms);
    }
    if let Some(path) = args.get(4) {
        let scores: Vec<_> = reference.iter().map(|p| p.scores()).collect();
        serde_json::to_writer(fs::File::create_new(path)?, &scores)?;
    }
    let report = json!({
        "load_ms": load_ms,
        "first_ms": first_ms,
        "warmup_ms": warmup_ms,
        "round_ms": round_ms,
        "items": inputs.len(),
        "tokens": tokens,
        "batch": batch,
    });
    println!("{report}");
    Ok(())
}

//! Local acoustic measurements and optional quantized classifiers.
mod acoustic;
pub use acoustic::decode;
mod features;
use anyhow::{Result, ensure};
use std::path::Path;
use talechime_ort::{session::Session, value::Tensor};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Gender,
    Age,
}

pub struct Classifier {
    kind: Kind,
    session: Session,
}
impl Classifier {
    pub fn load(kind: Kind, path: &Path) -> Result<Self> {
        fn open(path: &Path) -> talechime_ort::Result<Session> {
            talechime_ort::session_builder()?
                .with_intra_threads(5)?
                .commit_from_file(path)
        }
        Ok(Self {
            kind,
            session: open(path)?,
        })
    }
    pub fn verify(&mut self) -> Result<()> {
        let input: Vec<_> = (0..32000).map(|i| (i as f32 * 0.06).sin()).collect();
        self.predict(&input).map(drop)
    }
    fn predict(&mut self, x: &[f32]) -> Result<(usize, f32)> {
        let output = match self.kind {
            Kind::Gender => {
                let mut values = x.to_vec();
                features::normalize(&mut values, 1, 0);
                self.session
                    .run(talechime_ort::inputs!["input_values"=>Tensor::from_array(([1,x.len()],values))?])?
            }
            Kind::Age => {
                let features = features::mel(x);
                let n = features.len() / 160;
                self.session.run(
                    talechime_ort::inputs!["input_features"=>Tensor::from_array(([1,n,160],features))?,
        "attention_mask"=>Tensor::from_array(([1,n],vec![1i64;n]))?],
                )?
            }
        };
        let (_, logits) = output[0].try_extract_tensor::<f32>()?;
        ensure!(
            logits.len() == if self.kind == Kind::Gender { 2 } else { 7 }
                && logits.iter().all(|x| x.is_finite())
        );
        let (label, &best) = logits
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .ok_or_else(|| anyhow::anyhow!("empty logits"))?;
        Ok((
            label,
            1. / logits.iter().map(|v| (v - best).exp()).sum::<f32>(),
        ))
    }
}

#[derive(Debug)]
pub struct Analysis {
    pub hz: u16,
    pub span: u8,
    pub balance: i16,
    pub gender: Option<(usize, f32)>,
    pub age: Option<(usize, f32)>,
}

pub fn analyze<'a>(
    wav: &[u8],
    models: impl IntoIterator<Item = &'a mut Classifier>,
) -> Result<Analysis> {
    let (x, rate) = acoustic::decode(wav)?;
    let (hz, span) = acoustic::pitch(&x, rate)?;
    let mut result = Analysis {
        hz,
        span,
        balance: acoustic::balance(&x, rate),
        gender: None,
        age: None,
    };
    let mut models = models.into_iter().peekable();
    if models.peek().is_some() {
        let samples = features::resample(&x, rate);
        for model in models {
            // Failed heads stay unchecked so callers can retain other measurements and retry.
            let prediction = model.predict(&samples).ok();
            match model.kind {
                Kind::Gender => result.gender = prediction,
                Kind::Age => result.age = prediction,
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tone(seconds: usize, hz: f64) -> Vec<u8> {
        let mut wav = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut wav,
            hound::WavSpec {
                channels: 2,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for i in 0..seconds * 24000 {
            let sample = ((std::f64::consts::TAU * hz * i as f64 / 24000.).sin() * 12000.) as i16;
            writer.write_sample(sample).unwrap();
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();
        wav.into_inner()
    }
    #[test]
    fn stereo_without_models() {
        let row = analyze(&tone(3, 165.), []).unwrap();
        assert!(row.hz.abs_diff(165) <= 1);
        assert!(row.span <= 1);
        assert!(row.age.is_none() && row.gender.is_none());
    }
    #[test]
    fn invalid_clips_are_rejected() {
        for wav in [vec![], tone(1, 200.), tone(2, 0.)] {
            assert!(analyze(&wav, []).is_err());
        }
    }
    #[test]
    fn feature_shapes_and_normalization() {
        let (x, rate) = acoustic::decode(&tone(3, 180.)).unwrap();
        let samples = features::resample(&x, rate);
        assert_eq!(samples.len(), 48000);
        let mel = features::mel(&samples);
        assert_eq!(mel.len(), 149 * 160);
        assert!(mel.iter().all(|x| x.is_finite()));
    }
}

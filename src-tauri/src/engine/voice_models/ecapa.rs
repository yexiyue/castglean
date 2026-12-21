//! Paired, independently downloadable ECAPA weights and group centroids.
use super::{Model, ModelFile, Resource};
use anyhow::{Result, ensure};
use candle_core::{DType, Device};
use candle_nn::VarBuilder;
use std::path::Path;
use talechime_qwen3_tts::{
    audio::{AudioBuffer, resample},
    models::{SpeakerEncoderConfig, speaker::SpeakerEncoder},
};

const REPO: &str = "yexiyue/talechime-resources";
const REV: &str = "1933134b213b9cd46099cbb0c1ade969f88be17d";
const SHA: &str = "f3211761176a0fc483b7b768cf346b1e51e0b58ac6a2fe7cbaf7df30460812e8";
pub(crate) const ENCODER: Model = Model {
    id: "speaker-ecapa",
    name: "ECAPA-TDNN",
    kind: Resource::Encoder,
    repo: REPO,
    revision: REV,
    file: ModelFile {
        name: "native/castglean-voice-traits-v1/ecapa.safetensors",
        size: 17717712,
        sha256: SHA,
    },
};
pub(crate) const LABELS: Model = Model {
    id: "speaker-centers",
    name: "AISHELL-3",
    kind: Resource::Centers,
    repo: REPO,
    revision: REV,
    file: ModelFile {
        name: "native/castglean-voice-traits-v1/aishell3-centers.json",
        size: 50964,
        sha256: "5813af82937bd51b349395a14dca95c33a5649b47d9a57101d1884b7e12fdadf",
    },
};
const DIM: usize = 1024;
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Centers {
    schema: u8,
    encoder_sha256: String,
    male_young: Vec<f32>,
    male_mature: Vec<f32>,
    female_young: Vec<f32>,
    female_mature: Vec<f32>,
}
fn norm(v: &[f32]) -> Result<f64> {
    let length = v.iter().map(|&x| f64::from(x).powi(2)).sum::<f64>().sqrt();
    ensure!(
        v.len() == DIM && length.is_finite() && length > 1e-9,
        "invalid ECAPA vector"
    );
    Ok(length)
}
impl Centers {
    fn read(cache: &Path) -> Result<Self> {
        let row: Self = serde_json::from_slice(&LABELS.read_bytes(cache)?)?;
        ensure!(
            row.schema == 1 && row.encoder_sha256 == SHA,
            "incompatible centers"
        );
        for v in [
            &row.male_young,
            &row.male_mature,
            &row.female_young,
            &row.female_mature,
        ] {
            ensure!((norm(v)? - 1.).abs() < 1e-5);
        }
        Ok(row)
    }
    fn compare(&self, x: &[f32]) -> Result<[i16; 2]> {
        let length = norm(x)?;
        let margin = |young: &[f32], mature: &[f32]| {
            let dot = x
                .iter()
                .zip(young)
                .zip(mature)
                .map(|((&v, &a), &b)| f64::from(v) * (f64::from(a) - f64::from(b)))
                .sum::<f64>();
            (dot / length * 10000.).round() as i16
        };
        Ok([
            margin(&self.male_young, &self.male_mature),
            margin(&self.female_young, &self.female_mature),
        ])
    }
}
fn encoder(cache: &Path) -> Result<SpeakerEncoder> {
    let weights = ENCODER.read_bytes(cache)?;
    let vb = VarBuilder::from_buffered_safetensors(weights, DType::F32, &Device::Cpu)?;
    let config = SpeakerEncoderConfig {
        enc_dim: DIM,
        sample_rate: 24000,
        ..Default::default()
    };
    SpeakerEncoder::new(config, vb.pp("speaker_encoder"))
}
pub(super) fn verify(kind: Resource, cache: &Path) -> Result<()> {
    match kind {
        Resource::Encoder => {
            encoder(cache)?;
        }
        Resource::Centers => {
            Centers::read(cache)?;
        }
        Resource::Classifier(_) => anyhow::bail!("expected ECAPA resource"),
    }
    Ok(())
}
pub(crate) struct Comparator {
    encoder: SpeakerEncoder,
    centers: Centers,
}
impl Comparator {
    pub(crate) fn load(cache: &Path) -> Result<Self> {
        Ok(Self {
            centers: Centers::read(cache)?,
            encoder: encoder(cache)?,
        })
    }
    pub(crate) fn measure(&self, wav: &[u8]) -> Result<[i16; 2]> {
        let (samples, rate) = castglean_voice_analysis::decode(wav)?;
        let audio = AudioBuffer {
            samples: samples.into_iter().map(|x| x as f32).collect(),
            sample_rate: rate as u32,
        };
        let embedding = self
            .encoder
            .encode(&resample(&audio, 24000)?)?
            .flatten_all()?
            .to_vec1::<f32>()?;
        self.centers.compare(&embedding)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn reject_invalid_embeddings_and_compare_normalized_directions() {
        assert!(norm(&[0.; DIM]).is_err());
        assert!(norm(&[f32::NAN; DIM]).is_err());
        assert!(norm(&[1.; DIM - 1]).is_err());
        let mut a = vec![0.; DIM];
        a[0] = 1.;
        let mut b = vec![0.; DIM];
        b[1] = 1.;
        let c = Centers {
            schema: 1,
            encoder_sha256: SHA.into(),
            male_young: a.clone(),
            male_mature: b.clone(),
            female_young: b,
            female_mature: a.clone(),
        };
        a[0] = 4.;
        assert_eq!(c.compare(&a).unwrap(), [10000, -10000]);
    }
    #[test]
    #[ignore = "Requires pinned ECAPA resources and reference WAVs"]
    fn ecapa_matches_original_full_checkpoint() -> Result<()> {
        let cache = std::path::PathBuf::from(std::env::var("CASTGLEAN_TEST_HUB")?);
        let refs = std::path::PathBuf::from(std::env::var("CASTGLEAN_TEST_REFERENCES")?);
        let model = Comparator::load(&cache)?;
        assert!(model.measure(b"invalid").is_err());
        for (id, expected) in [
            ("young-m-01", [70, -70]),
            ("young-f-03", [-24, -18]),
            ("mature-m-02", [134, -59]),
            ("mature-f-01", [-11, -39]),
        ] {
            let actual = model.measure(&fs::read(refs.join(format!("{id}.wav")))?)?;
            assert!(
                actual.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 1),
                "{id} {actual:?}"
            );
        }
        Ok(())
    }
}

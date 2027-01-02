//! Bounded PCM collection for chapter units and short previews or references.
use std::io::Cursor;
use talechime::{Pcm, PcmStream, SynthesisState};
use tokio::sync::watch;

#[derive(Clone, Copy, Default)]
pub(crate) enum PcmBudget {
    #[default]
    Short,
    Unit,
}

#[derive(Default)]
pub(crate) struct Accumulator(Option<Pcm>, PcmBudget);
impl Accumulator {
    pub(crate) fn finish(self) -> Result<Pcm, String> {
        self.0.ok_or_else(|| "model produced no audio".into())
    }
    pub(crate) fn push(&mut self, pcm: &Pcm) -> Result<(), String> {
        pcm.duration_ms().map_err(|e| e.to_string())?;
        let old = self.0.as_ref().map_or(0, |audio| audio.samples.len());
        let samples = old
            .checked_add(pcm.samples.len())
            .ok_or("PCM size overflow")?;
        self.1.check(samples, pcm.sample_rate, pcm.channels)?;
        let audio = self.0.get_or_insert_with(|| Pcm {
            samples: vec![],
            sample_rate: pcm.sample_rate,
            channels: pcm.channels,
        });
        if (audio.sample_rate, audio.channels) != (pcm.sample_rate, pcm.channels) {
            return Err("PCM format changed during synthesis".into());
        }
        audio.samples.extend_from_slice(&pcm.samples);
        Ok(())
    }
}
impl PcmBudget {
    pub(super) fn check(
        self,
        samples: usize,
        sample_rate: u32,
        channels: u16,
    ) -> Result<(), String> {
        let (mib, seconds) = match self {
            PcmBudget::Short => (16, 30),
            PcmBudget::Unit => (64, 180),
        };
        if samples > mib * 1024 * 1024 / size_of::<f32>()
            || samples as u64 > u64::from(sample_rate) * u64::from(channels) * seconds
        {
            return Err("audio exceeds the collection budget".into());
        }
        Ok(())
    }

    pub(crate) async fn collect(
        self,
        mut stream: PcmStream,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<Pcm, String> {
        let result = async {
            let mut output = Accumulator(None, self);
            while let Some(block) = stream.recv().await {
                let block = block.map_err(|e| e.to_string())?;
                output.push(block.pcm())?;
                if !block.pcm().samples.is_empty() {
                    crate::telemetry::inference::pcm_ready();
                }
            }
            if stream.state() != SynthesisState::Completed {
                return Err("synthesis did not complete".into());
            }
            output.finish()
        };
        let outcome = tokio::select! { result = result => result, _ = cancelled(cancel) => Err("cancelled".into()) };
        if outcome.is_err() {
            stream.cancel().await;
        }
        outcome
    }
}

pub(crate) async fn cancelled(cancel: &mut watch::Receiver<bool>) {
    if *cancel.borrow() {
        return;
    }
    while cancel.changed().await.is_ok() {
        if *cancel.borrow() {
            break;
        }
    }
}

pub(crate) fn encode_wav(pcm: &Pcm) -> Result<Vec<u8>, String> {
    let mut bytes = Cursor::new(Vec::new());
    {
        let spec = hound::WavSpec {
            channels: pcm.channels,
            sample_rate: pcm.sample_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::new(&mut bytes, spec).map_err(|e| e.to_string())?;
        for sample in &pcm.samples {
            writer
                .write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
                .map_err(|e| e.to_string())?;
        }
        writer.finalize().map_err(|e| e.to_string())?;
    }
    Ok(bytes.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits_are_checked_before_append_and_invalid_pcm_is_rejected() {
        let mut accumulator = Accumulator::default();
        let pcm = Pcm {
            samples: vec![0.1; 24000 * 30],
            sample_rate: 24000,
            channels: 1,
        };
        accumulator.push(&pcm).unwrap();
        assert!(
            accumulator
                .push(&Pcm {
                    samples: vec![0.1],
                    sample_rate: 24000,
                    channels: 1
                })
                .is_err()
        );
        assert_eq!(accumulator.0.as_ref().unwrap().samples.len(), 24000 * 30);
        assert!(
            Accumulator::default()
                .push(&Pcm {
                    samples: vec![f32::NAN],
                    sample_rate: 24000,
                    channels: 1
                })
                .is_err()
        );
        assert!(
            Accumulator::default()
                .push(&Pcm {
                    samples: vec![0.0],
                    sample_rate: 0,
                    channels: 1
                })
                .is_err()
        );
    }
}

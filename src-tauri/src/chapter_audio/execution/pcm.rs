//! Collect one unit within the PCM budget and cancel failed streams.
use talechime::{Pcm, PcmStream, SynthesisState};
/// 单元级收集上限：远高于 120 字符单元的正常时长，仅用于拒绝失控输出。
const MAX_UNIT_SECONDS: u64 = 180;
const MAX_UNIT_SAMPLES: usize = 64 * 1024 * 1024 / size_of::<f32>();

pub(super) async fn collect(mut stream: PcmStream) -> Result<Pcm, String> {
    let result = async {
        let mut output: Option<Pcm> = None;
        while let Some(block) = stream.recv().await {
            let block = block.map_err(|e| e.to_string())?;
            let pcm = block.pcm();
            pcm.duration_ms().map_err(|e| e.to_string())?;
            let audio = output.get_or_insert_with(|| Pcm {
                samples: vec![],
                sample_rate: pcm.sample_rate,
                channels: pcm.channels,
            });
            if (audio.sample_rate, audio.channels) != (pcm.sample_rate, pcm.channels) {
                return Err("PCM format changed inside a unit".to_owned());
            }
            let samples = audio.samples.len() + pcm.samples.len();
            if samples > MAX_UNIT_SAMPLES
                || samples as u64
                    > u64::from(pcm.sample_rate) * u64::from(pcm.channels) * MAX_UNIT_SECONDS
            {
                return Err("unit audio exceeds the collection budget".to_owned());
            }
            audio.samples.extend_from_slice(&pcm.samples);
        }
        if stream.state() != SynthesisState::Completed {
            return Err("synthesis did not complete".to_owned());
        }
        output.ok_or_else(|| "model produced no audio".to_owned())
    };
    let outcome = result.await;
    if outcome.is_err() {
        stream.cancel().await;
    }
    outcome
}

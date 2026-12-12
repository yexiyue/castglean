//! Host-owned audio/silence plan shared by playback and WAV export.
pub(super) use super::wav::silence;
use super::{ChapterAudioError, ChapterAudioState, arrangement, store};
use sea_orm::DatabaseConnection;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub unit_index: u32,
    pub pause_after: Option<u32>,
    pub media_id: String,
    pub duration_ms: f64,
}
#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Playback {
    pub run_id: String,
    pub revision: u32,
    /// False when an earlier gap prevents measuring the start on the chapter clock.
    pub chapter_clock: bool,
    pub entries: Vec<Entry>,
    pub gap_index: Option<u32>,
}

/// Called on the blocking pool: disk headers, silence preparation, and DB reads.
pub(crate) async fn prepare(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    project: &str,
    run_id: &str,
    from: u32,
    clip_only: bool,
) -> Result<Playback, ChapterAudioError> {
    let row = store::find(db, run_id).await?;
    if row.project_id != project {
        return Err(ChapterAudioError::NotFound);
    }
    let arrangement = arrangement::read(db, &row).await?;
    let pauses: HashMap<_, _> = arrangement
        .pauses
        .iter()
        .map(|pause| (pause.after_index, pause.duration_ms))
        .collect();
    let units = store::units(db, run_id).await?;
    let mut output = Playback {
        run_id: run_id.into(),
        revision: arrangement.revision,
        chapter_clock: true,
        entries: vec![],
        gap_index: None,
    };
    for unit in units
        .iter()
        .filter(|unit| !clip_only || unit.index as u32 == from)
    {
        if unit.status == "empty" {
            continue;
        }
        let media = unit
            .media_id
            .as_ref()
            .and_then(|id| state.media_path(id).map(|p| (id, p)))
            .filter(|_| unit.status == "done")
            .map(|(id, path)| {
                let reader =
                    hound::WavReader::open(path).map_err(|_| ChapterAudioError::ReadFailed)?;
                let spec = reader.spec();
                if spec.bits_per_sample != 16 || spec.sample_format != hound::SampleFormat::Int {
                    return Err(ChapterAudioError::InvalidData);
                }
                let duration = f64::from(reader.duration()) / f64::from(spec.sample_rate) * 1000.0;
                Ok((id, spec, duration))
            })
            .transpose();
        let (id, spec, duration) = match media {
            Ok(Some(media)) => media,
            Ok(None) | Err(_) if (unit.index as u32) < from => {
                output.entries.clear();
                output.chapter_clock = false;
                continue;
            }
            Err(error) if unit.index as u32 == from || output.entries.is_empty() => {
                return Err(error);
            }
            Ok(None) | Err(_) => {
                output.gap_index = Some(unit.index as u32);
                break;
            }
        };
        output.entries.push(Entry {
            unit_index: unit.index as u32,
            pause_after: None,
            media_id: id.clone(),
            duration_ms: duration,
        });
        if clip_only {
            break;
        }
        if let Some(&pause_ms) = pauses.get(&(unit.index as u32)) {
            // A pause cannot make the next missing unit playable.
            let (media_id, duration_ms) = silence(state, run_id, pause_ms, spec)?;
            output.entries.push(Entry {
                unit_index: unit.index as u32,
                pause_after: Some(unit.index as u32),
                media_id,
                duration_ms,
            });
        }
    }
    Ok(output)
}

/// Bounded source excerpts for visible track units.
pub(crate) fn summaries(
    root: &std::path::Path,
    digest: &str,
    units: Vec<crate::database::entity::chapter_audio_unit::Model>,
    from: u32,
    count: u32,
) -> Result<Vec<(u32, String)>, ChapterAudioError> {
    if count > 128 {
        return Err(ChapterAudioError::InvalidData);
    }
    let units: Vec<_> = units
        .into_iter()
        .filter(|u| u.index >= from as i32)
        .take(count as usize)
        .collect();
    let ranges: Vec<_> = units
        .iter()
        .map(|u| {
            Ok((
                u32::try_from(u.range_start).map_err(|_| ChapterAudioError::InvalidData)?,
                u32::try_from(u.range_end).map_err(|_| ChapterAudioError::InvalidData)?,
            ))
        })
        .collect::<Result<_, ChapterAudioError>>()?;
    let texts = crate::project::source_asset_prefixes(root, digest, &ranges, 80)
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    Ok(units
        .into_iter()
        .zip(texts)
        .map(|(u, text)| (u.index as u32, text))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn silence_is_real_pcm_with_exact_frame_duration_and_reusable_identity() {
        let root = tempfile::tempdir().unwrap();
        let state = ChapterAudioState::new(root.path().into());
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 22050,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let (id, ms) = silence(&state, "r1", 810, spec).unwrap();
        assert!((ms - 810.0).abs() <= 1000.0 / 22050.0);
        let mut reader = hound::WavReader::open(state.media_path(&id).unwrap()).unwrap();
        assert!(reader.samples::<i16>().all(|s| s.unwrap() == 0));
        assert_eq!(silence(&state, "r1", 810, spec).unwrap().0, id);
    }
}

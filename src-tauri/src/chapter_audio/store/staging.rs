//! Create independent inherited units before publishing a derived recording.
use super::*;

impl ChapterAudioState {
    pub(in crate::chapter_audio) fn open(root: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&root)?;
        Ok(Self::new(root))
    }
}
/// An inherited recording keeps its resolved direction, even when the
/// new plan has only requested automatic classification.
pub(super) struct Staged {
    pub index: usize,
    pub media: String,
    pub duration: f64,
    pub config: String,
}

/// 沿用单元先落为派生任务目录内的独立副本（同卷硬链接，失败回退复制）；
/// 记录提交后才登记为可播放身份。空白单元没有音频，不在此列。
pub(super) fn stage_inherited(
    state: &ChapterAudioState,
    run_id: &str,
    inherited: &[(usize, &unit::Model)],
) -> Result<Vec<Staged>, ChapterAudioError> {
    if inherited.is_empty() {
        return Ok(Vec::new());
    }
    let dir = state.run_dir(run_id);
    std::fs::create_dir_all(&state.root).map_err(|_| ChapterAudioError::WriteFailed)?;
    std::fs::create_dir(&dir).map_err(|_| ChapterAudioError::WriteFailed)?;
    let staged: Result<Vec<_>, _> = inherited
        .iter()
        .map(|(index, source)| {
            let source_index =
                u32::try_from(source.index).map_err(|_| ChapterAudioError::InvalidData)?;
            let from = state.unit_path(&source.run_id, source_index);
            let to = state.unit_path(run_id, *index as u32);
            if std::fs::hard_link(&from, &to).is_err() {
                let staged = tempfile::NamedTempFile::new_in(&dir)
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
                std::fs::copy(&from, staged.path()).map_err(|_| ChapterAudioError::WriteFailed)?;
                staged
                    .as_file()
                    .sync_all()
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
                staged
                    .persist(&to)
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
            }
            Ok(Staged {
                index: *index,
                media: media_id(),
                duration: source.duration_ms.unwrap_or_default(),
                config: source
                    .config
                    .clone()
                    .ok_or(ChapterAudioError::InvalidData)?,
            })
        })
        .collect();
    if staged.is_err() {
        discard_inherited(state, run_id);
    }
    staged
}

pub(super) fn discard_inherited(state: &ChapterAudioState, run_id: &str) {
    if let Err(error) = std::fs::remove_dir_all(state.run_dir(run_id))
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(run_id, kind = ?error.kind(), "chapter audio staging cleanup failed");
    }
}

pub(in crate::chapter_audio) fn media_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

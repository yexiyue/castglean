//! Optional offline Baker frontend. Model preparation belongs to the model center.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
use talechime::{PinnedFile, PinnedManifest};
use talechime_ort::session::Session;
use talechime_ort::value::Tensor;

pub(crate) const BACKEND: &str = "wetts";
pub(crate) const MODEL: &str = "baker-bert";
const NETWORK: &str = "wetts/baker-bert/final.onnx";
const VOCAB: &str = "wetts/baker-bert/vocab.txt";
const LICENSE: &str = "wetts/baker-bert/LICENSE";
pub(crate) const MANIFEST: PinnedManifest = PinnedManifest {
    repo: "yexiyue/talechime-resources",
    revision: "d3dceb19e6cc05db73624ff4c12c7a76469fac7a",
    files: &[
        PinnedFile {
            name: NETWORK,
            size: 430523860,
            sha256: "0703cbca51ba2a2ee3bb49cb9db3c694a95b7690496ecaefa721121d37fee9c5",
        },
        PinnedFile {
            name: VOCAB,
            size: 109540,
            sha256: "45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c",
        },
        PinnedFile {
            name: LICENSE,
            size: 11358,
            sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
        },
    ],
};

pub(crate) fn matches(backend: &str, model: &str) -> bool {
    backend == BACKEND && model == MODEL
}

pub(crate) async fn verify(cache: &Path) -> anyhow::Result<()> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || {
        let result =
            Baker::load(&cache).and_then(|mut baker| baker.predict(&han_chars("今天阳光很好。")));
        anyhow::ensure!(result.is_some(), "Baker inference failed");
        Ok(())
    })
    .await?
}

static SESSION: Mutex<Option<(PathBuf, Baker)>> = Mutex::new(None);

pub(crate) fn unload() {
    if let Ok(mut session) = SESSION.lock() {
        *session = None;
    }
}

struct Baker {
    session: Session,
    ids: HashMap<String, i64>,
}

/// Relative exclusive UTF-8 ends of Han characters and their predicted levels.
/// Missing resources and inference failures leave the caller's rule planner intact.
pub(crate) fn boundaries(hub: &Path, text: &str) -> Vec<(usize, u8)> {
    if !hub.is_absolute() || !MANIFEST.present(hub) {
        return vec![];
    }
    let chars = han_chars(text);
    if chars.is_empty() {
        return vec![];
    }
    let Ok(mut state) = SESSION.lock() else {
        return vec![];
    };
    if state.as_ref().is_none_or(|(root, _)| *root != hub) {
        *state = Baker::load(hub).map(|model| (hub.to_owned(), model));
    }
    state
        .as_mut()
        .and_then(|(_, model)| model.predict(&chars))
        .unwrap_or_default()
}

fn han_chars(text: &str) -> Vec<(usize, char)> {
    text.char_indices()
        .filter(|&(_, c)| crate::tts_routing::policy::is_han(c))
        .map(|(i, c)| (i + c.len_utf8(), c))
        .collect()
}

impl Baker {
    fn load(hub: &Path) -> Option<Self> {
        MANIFEST.verified_path(hub, LICENSE).ok()??;
        let model = MANIFEST.verified_path(hub, NETWORK).ok()??;
        let vocab = MANIFEST.read_verified(hub, VOCAB).ok()?;
        // Token IDs are physical line numbers, including blank entries.
        let ids = std::str::from_utf8(&vocab)
            .ok()?
            .lines()
            .enumerate()
            .map(|(i, s)| (s.trim().to_owned(), i as i64))
            .collect();
        let session = talechime_ort::session_builder()
            .ok()?
            .with_intra_threads(2)
            .ok()?
            .commit_from_file(model)
            .ok()?;
        Some(Self { session, ids })
    }

    fn predict(&mut self, chars: &[(usize, char)]) -> Option<Vec<(usize, u8)>> {
        // BERT allows 512 positions including CLS and SEP. Keep context across
        // windows so artificial sentence endings never become split candidates.
        const CONTEXT: usize = 32;
        const STEP: usize = 510 - 2 * CONTEXT;
        let mut result = Vec::new();
        let mut start = 0;
        while start < chars.len() {
            let left = start.saturating_sub(CONTEXT);
            let right = (left + 510).min(chars.len());
            let end = if right == chars.len() {
                right
            } else {
                start + STEP
            };
            let mut tokens = Vec::with_capacity(right - left + 2);
            tokens.push(*self.ids.get("[CLS]")?);
            let unknown = *self.ids.get("[UNK]")?;
            let mut buffer = [0; 4];
            for &(_, c) in &chars[left..right] {
                let token: &str = c.encode_utf8(&mut buffer);
                tokens.push(*self.ids.get(token).unwrap_or(&unknown));
            }
            tokens.push(*self.ids.get("[SEP]")?);
            let len = tokens.len();
            let input = Tensor::from_array(([1, len], tokens)).ok()?;
            let outputs = self
                .session
                .run(talechime_ort::inputs!["input" => input])
                .ok()?;
            let (shape, scores) = outputs
                .get("prosody_output")?
                .try_extract_tensor::<f32>()
                .ok()?;
            if **shape != [1, len as i64, 5] || !scores.iter().all(|v| v.is_finite()) {
                return None;
            }
            let rows = scores.as_chunks::<5>().0.iter().skip(1 + start - left);
            for (&(offset, _), row) in chars[start..end].iter().zip(rows) {
                let level = (0..5).max_by(|&a, &b| row[a].total_cmp(&row[b]))?;
                if level >= 2 {
                    result.push((offset, level as u8));
                }
            }
            start = end;
        }
        Some(result)
    }
}

#[cfg(test)]
mod tests;

//! Read casting progress from an approval receipt and the latest preview states.
use super::{PreviewStatus, Receipt};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CastingProgress {
    pub total: u32,
    pub finished: u32,
    pub failed: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot<'a> {
    casting_receipt: Option<Receipt>,
    #[serde(borrow)]
    casting_previews: Option<Vec<PreviewState<'a>>>,
}

#[derive(Deserialize)]
struct PreviewState<'a> {
    id: &'a str,
    status: PreviewStatus,
}

impl CastingProgress {
    pub(crate) fn read(response: &Value) -> serde_json::Result<Option<Self>> {
        // A cast run can also contain answers unrelated to audition approval.
        if response.get("castingReceipt").is_none() {
            return Ok(None);
        }
        let snapshot = Snapshot::deserialize(response)?;
        let Some(Receipt::Approved { attempts }) = snapshot.casting_receipt else {
            return Ok(None);
        };
        let mut progress = Self {
            total: attempts.len() as u32,
            finished: 0,
            failed: 0,
        };
        let previews = snapshot.casting_previews.unwrap_or_default();
        for attempt in attempts {
            let Some(preview) = previews.iter().find(|item| item.id == attempt.id) else {
                continue;
            };
            match preview.status {
                PreviewStatus::Available => progress.finished += 1,
                PreviewStatus::Failed | PreviewStatus::Interrupted => {
                    progress.finished += 1;
                    progress.failed += 1;
                }
                PreviewStatus::Unapproved | PreviewStatus::Pending | PreviewStatus::Running => {}
            }
        }
        Ok(Some(progress))
    }
}

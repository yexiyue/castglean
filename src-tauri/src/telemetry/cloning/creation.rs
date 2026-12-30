//! The page can report bounded observations, never the result of a save or a playback.
use super::*;

#[derive(Clone, Copy, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
enum CloneQuality {
    Good,
    Review,
    Retake,
    Unknown,
}

#[derive(Clone, Copy, Deserialize, Serialize, specta::Type)]
enum CloneCount {
    #[serde(rename = "0")]
    None,
    #[serde(rename = "1")]
    One,
    #[serde(rename = "2")]
    Two,
    #[serde(rename = "3_plus")]
    Many,
}

#[derive(Clone, Copy, Deserialize, Serialize, specta::Type)]
pub(super) enum CloneModel {
    #[serde(rename = "qwen/0.6b-base")]
    QwenSmall,
    #[serde(rename = "qwen/1.7b-base")]
    QwenLarge,
    #[serde(rename = "voxcpm/2b-q8_0")]
    VoxQ8,
    #[serde(rename = "voxcpm/2b-bf16")]
    VoxBf16,
    #[serde(rename = "omnivoice/0.6b")]
    Omni,
    #[serde(rename = "indextts/2.5")]
    Index,
    #[serde(rename = "moss/nano-candle")]
    MossNano,
    #[serde(rename = "moss/realtime-1.7b")]
    MossRealtime,
    #[serde(rename = "cosyvoice3/0.5b")]
    Cosy,
    #[serde(rename = "other")]
    Other,
}

#[derive(Clone, Copy, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct CloneSaveFacts {
    first_attempt_accepted: bool,
    retry_bucket: CloneCount,
    rerecord_bucket: Option<CloneCount>,
    quality: CloneQuality,
    selected_model: Option<CloneModel>,
}

pub(crate) struct Creation {
    pub entry: CloneEntry,
    pub source: &'static str,
    pub processed: bool,
    pub previewed: bool,
    pub facts: Option<CloneSaveFacts>,
}

impl Creation {
    pub(super) fn fields(&self, first: bool, reopened: bool) -> Value {
        let mut fields = json!({
            "kind":"clone",
            "backend":"imported",
            "first_in_cohort":first,
            "cohort_reopened":reopened,
        });
        // The local playback receipt also protects voice version confirmation.
        // Only attach draft history when the front end still owns the same consent epoch.
        if let Some(facts) = self.facts {
            if matches!(self.source, "file" | "mic" | "system") {
                fields["source_kind"] = json!(self.source);
            }
            fields["entry"] = json!(self.entry);
            fields["processed"] = json!(self.processed);
            fields["save_path"] = json!(if self.previewed {
                "previewed"
            } else {
                "direct"
            });
            fields["quality"] = json!(facts.quality);
            fields["retry_bucket"] = json!(facts.retry_bucket);
            fields["first_attempt_accepted"] =
                json!(self.previewed && facts.first_attempt_accepted);
            if self.source == "mic"
                && let Some(value) = facts.rerecord_bucket
            {
                fields["rerecord_bucket"] = json!(value);
            }
            if self.previewed
                && let Some(value) = facts.selected_model
            {
                fields["selected_model"] = json!(value);
            }
        }
        fields
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_feedback_cannot_become_a_playback_receipt_or_carry_free_text() {
        let input = json!({"quality":"review","selected_model":"qwen/1.7b-base","retry_bucket":"2",
            "rerecord_bucket":"3_plus","first_attempt_accepted":true});
        for property in [
            "name",
            "error",
            "transcript",
            "device",
            "fingerprint",
            "voice_id",
            "path",
            "save_path",
            "source_kind",
            "quality",
            "retry_bucket",
            "rerecord_bucket",
            "selected_model",
            "first_attempt_accepted",
        ] {
            let mut invalid = input.clone();
            invalid[property] = json!("private");
            assert!(
                serde_json::from_value::<CloneSaveFacts>(invalid).is_err(),
                "{property}"
            );
        }
        let mut creation = Creation {
            entry: CloneEntry::Setup,
            source: "file",
            processed: true,
            previewed: false,
            facts: Some(serde_json::from_value(input).unwrap()),
        };
        let file = creation.fields(true, false);
        assert_eq!(file["save_path"], "direct");
        assert_eq!(file["first_attempt_accepted"], false);
        assert!(file.get("rerecord_bucket").is_none() && file.get("selected_model").is_none());
        creation.source = "system";
        let system = creation.fields(false, false);
        assert_eq!(system["source_kind"], "system");
        assert!(system.get("rerecord_bucket").is_none());
        creation.source = "private device";
        assert!(creation.fields(false, false).get("source_kind").is_none());
        creation.source = "mic";
        creation.previewed = true;
        let mic = creation.fields(false, false);
        assert_eq!(mic["rerecord_bucket"], "3_plus");
        assert_eq!(mic["selected_model"], "qwen/1.7b-base");
        assert_eq!(mic["quality"], "review");
        creation.facts = None;
        let after_revocation = creation.fields(false, false);
        for key in [
            "retry_bucket",
            "source_kind",
            "entry",
            "processed",
            "save_path",
            "selected_model",
        ] {
            assert!(after_revocation.get(key).is_none());
        }
    }
}

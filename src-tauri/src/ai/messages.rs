//! Persistable message parts; tool execution facts have one authoritative representation.
use super::output::Streamed;
use serde::{Deserialize, Serialize};

const MAX_SUBAGENT_ENTRIES: usize = 512;

#[derive(
    Debug, Clone, PartialEq, Serialize, Deserialize, sea_orm::FromJsonQueryResult, specta::Type,
)]
#[serde(try_from = "PartsDocument")]
pub(crate) struct MessageParts {
    version: u32,
    parts: Vec<MessagePart>,
}

#[derive(Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
struct PartsDocument {
    version: u32,
    parts: Vec<MessagePart>,
}

impl TryFrom<PartsDocument> for MessageParts {
    type Error = String;

    fn try_from(document: PartsDocument) -> Result<Self, Self::Error> {
        // v2: a subagent's work is an ordered list of entries (text,
        // reasoning, tool call) instead of one flattened text.
        if document.version != 2 {
            return Err("unsupported or oversized message parts".into());
        }
        if serde_json::to_vec(&document.parts)
            .map_err(|_| "invalid message parts")?
            .len()
            > 16 * 1024 * 1024
        {
            return Err("oversized message parts".into());
        }
        let mut calls = std::collections::HashSet::new();
        for part in &document.parts {
            if let MessagePart::Result { reference } = part
                && (reference.kind.is_empty()
                    || reference.kind.len() > 128
                    || reference.id.is_empty()
                    || reference.id.len() > 256
                    || reference.summary.len() > 4096)
            {
                return Err("invalid business result reference".into());
            }
            if let MessagePart::Tool {
                id,
                name,
                state,
                output,
                result,
                ..
            } = part
            {
                if id.is_empty()
                    || id.len() > 256
                    || name.is_empty()
                    || name.len() > 128
                    || !calls.insert(id.as_str())
                {
                    return Err("invalid or duplicate tool call identity".into());
                }
                if matches!(state, ToolState::Completed) && output.is_none() {
                    return Err("completed tool is missing its result".into());
                }
                if !matches!(state, ToolState::Completed) && result.is_some() {
                    return Err("unfinished tool cannot publish a business result".into());
                }
                if matches!(state, ToolState::Running) && output.is_some() {
                    return Err("running tool cannot have a completed output".into());
                }
                if result.as_ref().is_some_and(|r| {
                    r.kind.is_empty()
                        || r.kind.len() > 128
                        || r.id.is_empty()
                        || r.id.len() > 256
                        || r.summary.len() > 4096
                }) {
                    return Err("invalid business result reference".into());
                }
            }
            if let MessagePart::Subagent { task } = part {
                if task.id.is_empty() || task.agent.is_empty() {
                    return Err("invalid subagent identity".into());
                }
                if task.entries.len() > MAX_SUBAGENT_ENTRIES || task.transcript_bytes() > 256 * 1024
                {
                    return Err("oversized subagent transcript".into());
                }
                for entry in &task.entries {
                    let valid = match entry {
                        SubagentEntry::Text { text } | SubagentEntry::Reasoning { text } => {
                            !text.is_empty()
                        }
                        SubagentEntry::Tool { call_id, name } => {
                            !call_id.is_empty()
                                && call_id.len() <= 256
                                && !name.is_empty()
                                && name.len() <= 128
                        }
                        SubagentEntry::ModelBoundary { anchor } => !anchor.is_empty(),
                    };
                    if !valid {
                        return Err("invalid subagent transcript entry".into());
                    }
                }
            }
        }
        // A child records a tool call when the call is attributed to it, which
        // is before the tool registers its own fact, so an entry may cite a
        // call this message does not carry yet.
        Ok(Self {
            version: document.version,
            parts: document.parts,
        })
    }
}

impl MessageParts {
    pub(crate) fn new(parts: Vec<MessagePart>) -> Result<Self, String> {
        PartsDocument { version: 2, parts }.try_into()
    }

    pub(super) fn fork_boundary(&self) -> Option<&str> {
        self.parts.iter().find_map(|part| match part {
            MessagePart::ForkBoundary { message_id } => Some(message_id.as_str()),
            _ => None,
        })
    }

    pub(super) fn into_parts(self) -> Vec<MessagePart> {
        self.parts
    }

    pub(crate) fn parts(&self) -> &[MessagePart] {
        &self.parts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn invalid_tool_lifecycle_is_rejected() {
        let part = json!({"type":"tool", "id":"call", "name":"finish_splitting", "input":{}, "state":"completed", "output":null, "result":null});
        assert!(
            serde_json::from_value::<MessageParts>(json!({"version":2, "parts":[part]})).is_err()
        );
        assert!(MessageParts::new(Vec::new()).is_ok());
    }

    #[test]
    fn parts_without_an_ordered_transcript_are_not_misread() {
        // v1 kept one flattened text per subagent; the order cannot be rebuilt,
        // so such a document is refused instead of being read as something else.
        assert!(serde_json::from_value::<MessageParts>(json!({"version":1, "parts":[]})).is_err());
        assert!(serde_json::from_str::<MessageParts>(r#"{"parts":[]}"#).is_err());
    }

    #[test]
    fn transcript_caps_preserve_tool_attribution_and_utf8() {
        let mut task = SubagentView {
            id: "delegate".into(),
            agent: "delegate".into(),
            parent: None,
            title: "Delegate".into(),
            state: ToolState::Running,
            timing: None,
            entries: Vec::new(),
        };
        task.push_fragment(&Streamed::Text(&"章".repeat(90_000)));
        assert_eq!(task.transcript_bytes(), 256 * 1024 - 1);
        task.entries.clear();
        for index in 0..MAX_SUBAGENT_ENTRIES {
            task.push_fragment(&if index % 2 == 0 {
                Streamed::Reasoning("片段")
            } else {
                Streamed::Text("片段")
            });
        }
        task.push_fragment(&Streamed::Text("尾段"));
        assert!(task.record_tool("read".into(), "read_context".into()));
        assert_eq!(task.entries.len(), MAX_SUBAGENT_ENTRIES);
        assert_eq!(task.tool_call_ids().collect::<Vec<_>>(), ["read"]);
        assert!(MessageParts::new(vec![MessagePart::Subagent { task }]).is_ok());
    }

    #[test]
    fn tool_result_is_stored_once_with_typed_reference() {
        let value = json!({"version":2, "parts":[{"type":"text","text":"已生成方案"}, {"type":"tool","id":"call", "name":"finish_splitting", "input":{}, "state":"completed", "output":{"count":2}, "result":{"kind":"chapter_split_proposal", "id":"p", "summary":"两章"}}]});
        let parts: MessageParts = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(parts).unwrap(), value);
    }

    #[test]
    fn duplicate_tool_facts_and_running_results_are_rejected() {
        let part = json!({"type":"tool", "id":"call", "name":"directory", "input":{}, "state":"running", "output":null, "result":null});
        assert!(
            serde_json::from_value::<MessageParts>(json!({"version":2, "parts":[part, part]}))
                .is_err()
        );
        let mut part = part;
        part["output"] = json!({"count":2});
        assert!(
            serde_json::from_value::<MessageParts>(json!({"version":2, "parts":[part]})).is_err()
        );
    }

    #[test]
    fn unknown_result_kind_preserves_a_bounded_summary() {
        let value = json!({"version":2, "parts":[{"type":"tool", "id":"call", "name":"future_tool", "input":{}, "state":"completed", "output":{}, "result":{"kind":"future_result", "id":"p", "summary":"供人工审阅的摘要"}}]});
        let parts: MessageParts = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(parts).unwrap(), value);
        let mut invalid = value;
        invalid["parts"][0]["result"]["id"] = json!("");
        assert!(serde_json::from_value::<MessageParts>(invalid).is_err());
    }

    #[test]
    fn message_size_is_bounded_before_persistence() {
        let value =
            json!({"version":2, "parts":[{"type":"text", "text":"x".repeat(16*1024*1024)}]});
        assert!(serde_json::from_value::<MessageParts>(value).is_err());
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum MessagePart {
    Reasoning {
        text: String,
    },
    Text {
        text: String,
    },
    ForkBoundary {
        message_id: String,
    },
    ModelBoundary {
        anchor: String,
    },
    Supervision {
        id: String,
        target: Option<String>,
        text: String,
    },
    Result {
        reference: ResultReference,
    },
    Subagent {
        task: SubagentView,
    },
    Tool {
        id: String,
        name: String,
        // Tool JSON has no frontend schema. It must remain untrusted and must
        // never enable a global i64/u64 -> JavaScript number conversion.
        #[specta(type = specta_typescript::Unknown)]
        input: serde_json::Value,
        state: ToolState,
        #[specta(type = Option<specta_typescript::Unknown>)]
        output: Option<serde_json::Value>,
        result: Option<ResultReference>,
    },
}

/// One step of a subagent's work, in the order it happened. A child is a
/// conversation of its own (text, a tool call, more text…), so the order is
/// part of the fact and cannot be rebuilt from a flat text plus a set of ids.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum SubagentEntry {
    Text { text: String },
    Reasoning { text: String },
    Tool { call_id: String, name: String },
    ModelBoundary { anchor: String },
}

/// Wall-clock interval from delegation through its latest terminal turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SubagentTiming {
    pub started_at_ms: String,
    pub completed_at_ms: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SubagentView {
    pub id: String,
    pub agent: String,
    #[serde(default)]
    pub parent: Option<String>,
    pub title: String,
    pub state: ToolState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timing: Option<SubagentTiming>,
    pub entries: Vec<SubagentEntry>,
}

impl SubagentView {
    pub(crate) fn begin_model(&mut self, anchor: &str) {
        if let Some(index) = self
            .entries
            .iter()
            .rposition(|entry| matches!(entry, SubagentEntry::ModelBoundary { .. }))
        {
            let replayed = matches!(&self.entries[index],
                SubagentEntry::ModelBoundary { anchor: saved } if saved == anchor);
            self.entries.remove(index);
            if replayed {
                let mut tail = self.entries.split_off(index);
                tail.retain(|entry| matches!(entry, SubagentEntry::Tool { .. }));
                self.entries.extend(tail);
            }
        }
        if self.entries.len() < MAX_SUBAGENT_ENTRIES {
            self.entries.push(SubagentEntry::ModelBoundary {
                anchor: anchor.into(),
            });
        }
    }

    pub(crate) fn set_state(&mut self, state: ToolState) -> bool {
        if self.state == state {
            return false;
        }
        self.state = state;
        if let Some(timing) = self.timing.as_mut() {
            timing.completed_at_ms =
                (state != ToolState::Running).then(crate::timestamp::unix_milliseconds);
        }
        true
    }

    /// The call ids of the tools this child dispatched, in order.
    pub(crate) fn tool_call_ids(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().filter_map(|entry| match entry {
            SubagentEntry::Tool { call_id, .. } => Some(call_id.as_str()),
            _ => None,
        })
    }

    /// Appends a streamed fragment, merging it into the previous entry when
    /// that entry is the same kind, so one paragraph stays one entry.
    pub(crate) fn push_fragment(&mut self, part: &Streamed<'_>) {
        if let Streamed::BeginModel(anchor) = part {
            self.begin_model(anchor);
            return;
        }
        let reasoning = part.is_reasoning();
        let fragment = part.text();
        let room = (256_usize * 1024).saturating_sub(self.transcript_bytes());
        let fragment = &fragment[..fragment.floor_char_boundary(room.min(fragment.len()))];
        if fragment.is_empty() {
            return;
        }
        let merged = match self.entries.last_mut() {
            Some(SubagentEntry::Text { text }) if !reasoning => {
                text.push_str(fragment);
                true
            }
            Some(SubagentEntry::Reasoning { text }) if reasoning => {
                text.push_str(fragment);
                true
            }
            _ => false,
        };
        if !merged && self.entries.len() < MAX_SUBAGENT_ENTRIES {
            self.entries.push(if reasoning {
                SubagentEntry::Reasoning {
                    text: fragment.into(),
                }
            } else {
                SubagentEntry::Text {
                    text: fragment.into(),
                }
            });
        }
    }

    /// Tool links own delegation and cancellation. If the display transcript
    /// is full, make space by dropping its oldest prose instead of losing the
    /// owner of an accepted call.
    pub(crate) fn record_tool(&mut self, call_id: String, name: String) -> bool {
        if self.tool_call_ids().any(|known| known == call_id) {
            return true;
        }
        if self.entries.len() == MAX_SUBAGENT_ENTRIES {
            let Some(index) = self.entries.iter().position(|entry| {
                matches!(
                    entry,
                    SubagentEntry::Text { .. } | SubagentEntry::Reasoning { .. }
                )
            }) else {
                return false;
            };
            self.entries.remove(index);
        }
        self.entries.push(SubagentEntry::Tool { call_id, name });
        true
    }

    /// The text the child said, in order, without reasoning and tool calls.
    #[cfg(test)]
    pub(crate) fn text(&self) -> String {
        self.entries
            .iter()
            .filter_map(|entry| match entry {
                SubagentEntry::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    /// Bytes of text and reasoning this child has produced so far.
    pub(crate) fn transcript_bytes(&self) -> usize {
        self.entries
            .iter()
            .map(|entry| match entry {
                SubagentEntry::Text { text } | SubagentEntry::Reasoning { text } => text.len(),
                SubagentEntry::Tool { .. } | SubagentEntry::ModelBoundary { .. } => 0,
            })
            .sum()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToolState {
    Running,
    Completed,
    Failed,
    Interrupted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResultReference {
    pub kind: String,
    pub id: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<ResultNotice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ResultNotice {
    ManualAttributionUpdated,
}

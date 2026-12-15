//! Host-private chapter attribution draft. Pure in-memory state: no database, transport or request quota.
//! `result` is a validated phase boundary, never a partially completed tool loop.
//! Segment evidence is source provenance, not model-generated semantic rationale.
pub(super) use self::dto::{
    CoreCharacter, CoreGroupSource, CoreRange, CoreReview, NewCharacter, ValidatedAnalysis,
};
use self::dto::{
    CoreCharacter as Character, CoreIssue as Issue, CoreRange as Range, CoreReview as Review,
    CoreSegment as Segment, CoreSuggestion as Suggestion, InputState, candidate_id, hash,
};
mod checkpoint;
mod dto;
mod error;
use anyhow::{Result, bail, ensure};
pub(super) use error::Code;
use rig_core::tool::args_schema;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex},
    time::Instant,
};

mod annotations;
mod audit;
mod compact;
mod context;
mod tools;
pub(super) use tools::register_tools;

use crate::{ai::tool_input::present, chapter_audio::NarrationCue, voice_binding::VoiceGender};

enum Command {
    Read(ReadSource),
    Patch(Patch),
    #[cfg(test)]
    Propose(Proposal),
    #[cfg(test)]
    Check,
    Review(Finish),
    Partition(compact::Partition),
}
#[cfg(test)]
impl Command {
    fn decode(draft: &Draft, name: &str, args: &Value) -> std::result::Result<Self, Code> {
        fn parse<T: serde::de::DeserializeOwned>(
            args: &Value,
            code: Code,
        ) -> std::result::Result<T, Code> {
            serde_json::from_value(args.clone()).map_err(|_| code)
        }
        match name {
            "read_source" => parse(args, Code::ReadFrom).map(Self::Read),
            "patch_annotations" => parse(args, Code::PatchArguments).map(Self::Patch),
            "propose_characters" => parse(args, Code::ProposalArguments).map(Self::Propose),
            "check_draft" => Ok(Self::Check),
            "finish_analysis" if draft.compact && draft.state.evaluation_task != "review" => {
                parse(args, Code::PartitionArguments).map(Self::Partition)
            }
            "finish_analysis" => parse(args, Code::FinishArguments).map(Self::Review),
            _ => Err(Code::UnknownTool),
        }
    }
}

pub(super) type SharedDraft = Arc<Mutex<Draft>>;
/// Chapter attribution prompt, without the experimental model-request quota.
#[cfg(test)]
pub(super) fn prompt() -> &'static str {
    prompt_for(false)
}

pub(super) fn prompt_for(llm_cue: bool) -> &'static str {
    if llm_cue {
        compact::PROMPT_WITH_CUE.as_str()
    } else {
        compact::PROMPT
    }
}
pub(super) const MAX_TOOL_CALLS: usize = 32;
pub(super) const MAX_REPAIR_ROUNDS: usize = 3;
/// Keep audit records and persisted tool observations on the same allowlist.
pub(super) fn known_tool(name: &str) -> Option<&'static str> {
    [
        "read_source",
        "analyze_emotion",
        "patch_annotations",
        "finish_analysis",
    ]
    .into_iter()
    .find(|&known| known == name)
}

pub(super) const PROTOCOL_VERSION: &str = "chapter-attribution-tools/3";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Piece {
    pub id: String,
    pub text: String,
    pub start: usize,
    pub end: usize,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireSegment {
    #[schemars(length(min = 1), extend("uniqueItems" = true))]
    pieces: Vec<String>,
    #[schemars(with = "super::types::SegmentKind")]
    kind: String,
    speaker: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(length(min = 2))]
    candidates: Option<Vec<String>>,
    #[schemars(length(min = 1))]
    evidence: Vec<String>,
    reason: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    cue: Option<NarrationCue>,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Patch {
    operation_id: String,
    expected_revision: u64,
    #[schemars(length(min = 1))]
    segments: Vec<WireSegment>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    finalize: Option<bool>,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProposedCharacter {
    #[serde(rename = "ref")]
    #[schemars(regex(pattern = r"^new:[A-Za-z0-9_-]+$"), length(max = 132))]
    reference: String,
    name: String,
    #[schemars(length(min = 1))]
    evidence: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Proposal {
    operation_id: String,
    expected_revision: u64,
    #[schemars(length(min = 1))]
    characters: Vec<ProposedCharacter>,
}

// Location payloads are extensible; the rejection identity is a closed enum.
#[derive(Debug, thiserror::Error)]
#[error("{code}")]
struct Rejection {
    code: Code,
    details: Value,
}
pub(super) fn code(error: &anyhow::Error) -> Code {
    error
        .downcast_ref::<Rejection>()
        .map(|r| r.code)
        .or_else(|| error.downcast_ref::<Code>().copied())
        .unwrap_or(Code::InternalError)
}
fn located(error: anyhow::Error, details: Value) -> anyhow::Error {
    Rejection {
        code: code(&error),
        details,
    }
    .into()
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct SuggestionArgs {
    #[serde(rename = "groupMode", default, skip_serializing_if = "Option::is_none")]
    group_mode: Option<super::types::GroupSpeechMode>,
    #[schemars(with = "super::types::SegmentKind")]
    kind: String,
    speaker: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(length(min = 2))]
    candidates: Option<Vec<String>>,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewSuggestion {
    target_id: String,
    suggestion: SuggestionArgs,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Finish {
    expected_revision: u64,
    #[serde(default)]
    issues: Vec<ReviewSuggestion>,
}

pub(super) struct SourcePassage<'a> {
    pub before: &'a str,
    pub prefix: &'a str,
    pub text: &'a str,
}

pub(super) struct Draft {
    genders: BTreeMap<String, VoiceGender>,
    state: InputState,
    pub pieces: Vec<Piece>,
    pub revision: u64,
    segments: Vec<Segment>,
    operations: BTreeMap<String, (String, Value)>,
    character_refs: BTreeMap<String, String>,
    piece_revisions: Vec<u64>,
    done: bool,
    review: Option<Review>,
    logs: Vec<audit::Audit>,
    pub repair_rounds: usize,
    pub calls: usize,
    pub first_check_valid: Option<bool>,
    allow_discovery: bool,
    compact: bool,
    llm_cue: bool,
}
impl Draft {
    fn new(state: InputState) -> Result<Self> {
        state.validate()?;
        let mut pieces = Vec::new();
        let mut start = 0;
        let mut count = 0;
        for (offset, ch) in state.source.text.char_indices() {
            if matches!(ch, '“' | '‘' | '「' | '『' | '"') && offset > start {
                pieces.push(Piece {
                    id: format!("p{}", pieces.len()),
                    text: state.source.text[start..offset].into(),
                    start,
                    end: offset,
                });
                start = offset;
                count = 0;
            }
            count += 1;
            let end = offset + ch.len_utf8();
            if count >= 120
                || matches!(
                    ch,
                    '\n' | '\r'
                        | '。'
                        | '！'
                        | '？'
                        | '，'
                        | '：'
                        | '“'
                        | '”'
                        | '‘'
                        | '’'
                        | '「'
                        | '」'
                        | '『'
                        | '』'
                        | '!'
                        | '?'
                        | ';'
                        | '；'
                        | ':'
                        | ','
                )
            {
                pieces.push(Piece {
                    id: format!("p{}", pieces.len()),
                    text: state.source.text[start..end].into(),
                    start,
                    end,
                });
                start = end;
                count = 0;
            }
        }
        if start < state.source.text.len() {
            pieces.push(Piece {
                id: format!("p{}", pieces.len()),
                text: state.source.text[start..].into(),
                start,
                end: state.source.text.len(),
            });
        }
        Ok(Self {
            genders: BTreeMap::new(),
            piece_revisions: vec![0; pieces.len()],
            character_refs: BTreeMap::new(),
            state,
            pieces,
            revision: 0,
            segments: vec![],
            operations: BTreeMap::new(),
            done: false,
            review: None,
            logs: vec![],
            repair_rounds: 0,
            calls: 0,
            first_check_valid: None,
            allow_discovery: true,
            compact: false,
            llm_cue: false,
        })
    }
    pub(super) fn prompt(&self) -> &'static str {
        prompt_for(self.llm_cue && self.state.evaluation_task != "review")
    }
    fn validated_cue(
        &self,
        cue: Option<NarrationCue>,
        error: Code,
    ) -> Result<Option<NarrationCue>> {
        ensure!(self.llm_cue || cue.is_none(), error);
        Ok(self.llm_cue.then_some(cue.unwrap_or(NarrationCue::Plain)))
    }

    pub fn finished(&self) -> bool {
        self.done
    }
    pub fn terminal(&self) -> bool {
        self.done || self.calls >= MAX_TOOL_CALLS || self.repair_rounds >= MAX_REPAIR_ROUNDS
    }
    #[cfg(test)]
    fn segments(&self) -> Vec<Segment> {
        if self.state.evaluation_task == "review" {
            self.state
                .review_input
                .as_ref()
                .map(|a| a.segments.clone())
                .unwrap_or_default()
        } else {
            self.segments.clone()
        }
    }
    #[cfg(test)]
    pub fn audit(&self) -> &[audit::Audit] {
        &self.logs
    }
    pub fn review_result(&self) -> Option<CoreReview> {
        self.review.clone()
    }
    pub fn input(&self) -> serde_json::Result<Value> {
        context::input(self)
    }
    fn index(&self, id: &str) -> Result<usize> {
        let n = id
            .strip_prefix('p')
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|i| format!("p{i}") == id && *i < self.pieces.len());
        n.ok_or_else(|| anyhow::anyhow!(Code::UnknownPiece))
    }
    fn range(&self, from: &str, to: &str) -> Result<Range> {
        let a = self.index(from)?;
        let b = self.index(to)?;
        ensure!(a <= b, Code::ReversedRange);
        Ok(Range {
            start: self.pieces[a].start,
            end: self.pieces[b].end,
        })
    }
    pub(super) fn reserve_emotion(
        &mut self,
        args: Option<ReadSource>,
    ) -> Result<SourcePassage<'_>> {
        // Reserve a call before yielding, including rejected invocations.
        let active = self.ensure_active();
        self.calls += 1;
        active?;
        ensure!(
            self.state.evaluation_task == "analysis",
            Code::ToolNotOffered
        );
        let ReadSource { from, to } = args.ok_or(Code::EmotionArguments)?;
        let range = self.range(&from, &to)?;
        let source = &self.state.source.text;
        let text = &source[range.start..range.end];
        ensure!(
            text.chars().nth(120).is_none() && !text.trim().is_empty(),
            Code::EmotionTarget
        );
        // At a window boundary only the already supplied read-only overlap may be used.
        let before = self.state.aliases["readOnlyBefore"]
            .as_str()
            .unwrap_or_default();
        Ok(SourcePassage {
            before,
            prefix: &source[..range.start],
            text,
        })
    }
    fn operation(&self, tool: &str, id: &str, args: &Value) -> Result<(String, Option<Value>)> {
        ensure!(!id.trim().is_empty() && id.len() <= 128, Code::OperationId);
        let fingerprint = hash(serde_json::to_string(&(tool, args))?.as_bytes());
        let replay = if let Some((old, reply)) = self.operations.get(id) {
            ensure!(old == &fingerprint, Code::OperationIdConflict);
            Some(reply.clone())
        } else {
            None
        };
        Ok((fingerprint, replay))
    }
    fn resolve_identity(&self, id: &str) -> String {
        self.character_refs
            .get(id)
            .map(String::as_str)
            .unwrap_or(id)
            .to_owned()
    }
    fn propose(&mut self, p: Proposal, args: Value) -> Result<Value> {
        ensure!(
            self.state.evaluation_task != "review",
            Code::ReviewIsReadOnly
        );
        ensure!(self.allow_discovery, Code::IdentityScopeKnownOnly);
        let (fingerprint, replay) = self.operation("propose_characters", &p.operation_id, &args)?;
        if let Some(reply) = replay {
            return Ok(reply);
        }
        ensure!(p.expected_revision <= self.revision, Code::RevisionConflict);
        ensure!(!p.characters.is_empty(), Code::CharactersRequired);
        let mut refs = BTreeSet::new();
        for (index, c) in p.characters.iter().enumerate() {
            (|| -> Result<()> {
                ensure!(
                    c.reference
                        .strip_prefix("new:")
                        .is_some_and(|s| !s.is_empty()
                            && s.len() <= 128
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))),
                    Code::CharacterRef
                );
                ensure!(
                    refs.insert(&c.reference)
                        && !self.character_refs.contains_key(&c.reference)
                        && !self
                            .state
                            .characters
                            .iter()
                            .any(|old| old.id == c.reference),
                    Code::CharacterRefConflict
                );
                ensure!(
                    !c.name.trim().is_empty() && c.name.chars().count() <= 120,
                    Code::CharacterName
                );
                ensure!(!c.evidence.is_empty(), Code::CharacterEvidence);
                for id in &c.evidence {
                    self.index(id)?;
                }
                Ok(())
            })()
            .map_err(|e| {
                located(
                    e,
                    json!({"characterIndex":index,"offendingIds":[c.reference]}),
                )
            })?;
        }
        let mut mapping = BTreeMap::new();
        for c in p.characters {
            let id = candidate_id(&self.state.source.sha256, &c.reference);
            ensure!(
                !self.state.characters.iter().any(|known| known.id == id),
                Code::CandidateIdConflict
            );
            let evidence = c
                .evidence
                .iter()
                .map(|piece| self.range(piece, piece))
                .collect::<Result<Vec<_>>>()?;
            self.state.new_characters.push(NewCharacter {
                reference: c.reference.clone(),
                id: id.clone(),
                name: c.name.clone(),
                evidence,
            });
            mapping.insert(c.reference.clone(), id.clone());
            self.character_refs.insert(c.reference, id.clone());
            self.state.characters.push(Character {
                id,
                name: c.name,
                description: None,
                extra: BTreeMap::new(),
            });
        }
        self.revision += 1;
        let reply =
            json!({"ok":true,"characterRefs":mapping,"revision":self.revision,"confirmed":false});
        self.operations
            .insert(p.operation_id, (fingerprint, reply.clone()));
        Ok(reply)
    }
    fn ensure_active(&self) -> Result<()> {
        ensure!(!self.done, Code::DraftAlreadyFinished);
        ensure!(self.calls < MAX_TOOL_CALLS, Code::ToolBudgetExhausted);
        ensure!(
            self.repair_rounds < MAX_REPAIR_ROUNDS,
            Code::RepairBudgetExhausted
        );
        Ok(())
    }
    fn execute(
        &mut self,
        name: &str,
        args: Value,
        command: std::result::Result<Command, Code>,
    ) -> Result<Value> {
        if self.done && self.state.evaluation_task == "analysis" {
            let mut replay_args = args.clone();
            let tool = if name == "finish_analysis" {
                Some("finish_analysis")
            } else if name == "patch_annotations" && args["finalize"] == true {
                if let Some(object) = replay_args.as_object_mut() {
                    object.remove("finalize");
                }
                Some("patch_annotations_finalize")
            } else {
                None
            };
            if let (Some(tool), Some(id)) = (tool, replay_args["operationId"].as_str()) {
                let (_, replay) = self.operation(tool, id, &replay_args)?;
                if let Some(reply) = replay {
                    return Ok(reply);
                }
            }
        }
        self.ensure_active()?;
        ensure!(
            self.definitions()
                .iter()
                .any(|(offered, _, _)| *offered == name),
            Code::ToolNotOffered
        );
        match command? {
            Command::Read(ReadSource { from, to }) => {
                let r = self.range(&from, &to)?;
                Ok(
                    json!({"ok":true,"revision":self.revision,"pieces":self.pieces.iter().filter(|p|p.start>=r.start&&p.end<=r.end).collect::<Vec<_>>()}),
                )
            }
            #[cfg(test)]
            Command::Propose(p) => self.propose(p, args),
            Command::Patch(p) if self.compact && p.finalize.is_some() => {
                self.patch_and_finish(p, args)
            }
            Command::Patch(p) => self.patch(p, args),
            #[cfg(test)]
            Command::Check => Ok(self.check()),
            Command::Review(f) => self.finish(f, args),
            Command::Partition(p) => self.submit_partition(p, args),
        }
    }

    fn feedback(&self, args: &Value, value: &mut Value) {
        let rejection: Option<Code> = serde_json::from_value(value["error"].clone()).ok();
        value["revision"] = json!(self.revision);
        value["validPieceRange"] = json!({"from":self.pieces.first().map(|p| &p.id),
            "to":self.pieces.last().map(|p| &p.id),"count":self.pieces.len()});
        // Inspect only protocol ID fields; never echo names, reasons or source text.
        fn ids<'a>(v: &'a Value, found: &mut Vec<(&'a str, bool)>) {
            if let Some(obj) = v.as_object() {
                for (key, v) in obj {
                    match key.as_str() {
                        "from" | "to" | "speaker" => {
                            if let Some(id) = v.as_str() {
                                found.push((id, key != "speaker"));
                            }
                        }
                        "pieces" | "evidence" | "candidates" => {
                            if let Some(a) = v.as_array() {
                                found.extend(
                                    a.iter()
                                        .filter_map(Value::as_str)
                                        .map(|id| (id, key != "candidates")),
                                );
                            }
                        }
                        "characters" | "segments" | "issues" => {
                            if let Some(a) = v.as_array() {
                                for item in a {
                                    ids(item, found);
                                }
                            }
                        }
                        "suggestion" => ids(v, found),
                        _ => {}
                    }
                }
            }
        }
        let mut found = Vec::new();
        // Malformed finish fields are not known to be protocol IDs. Return
        // only the declared schema, rather than echoing arbitrary strings.
        if !matches!(
            rejection,
            Some(Code::FinishArguments | Code::PartitionArguments)
        ) {
            ids(args, &mut found);
        }
        let unknown = found
            .into_iter()
            .filter(|(id, piece)| {
                if *piece {
                    self.index(id).is_err()
                } else {
                    !["narrator", "unknown"].contains(id)
                        && !self
                            .state
                            .characters
                            .iter()
                            .any(|c| c.id == self.resolve_identity(id))
                }
            })
            .map(|(id, _)| id)
            .collect::<BTreeSet<_>>();
        value["unknownIds"] = json!(unknown.iter().take(16).collect::<Vec<_>>());
        if value.get("offendingIds").is_none() {
            value["offendingIds"] = value["unknownIds"].clone();
        }
        if matches!(
            rejection,
            Some(Code::FinishArguments | Code::PartitionArguments)
        ) {
            // Return the declared contract, never serde's potentially private
            // offending value or the submitted argument object.
            value["expectedSchema"] = self
                .definitions()
                .into_iter()
                .find(|(name, _, _)| *name == "finish_analysis")
                .map(|(_, _, schema)| schema)
                .unwrap_or(Value::Null);
        }
        value["hint"] = json!(match rejection {
            Some(Code::CandidatesRequireUnknown) =>
                "Omit candidates for a known speaker or narrator. Only speaker=unknown may include at least two distinct registered candidates. Correct the indicated run or review suggestion, not the character identity declaration.",
            Some(Code::PartitionOrderOrBounds) | Some(Code::PartitionIncomplete) =>
                "Runs explicitly label consecutive source pieces from 0 through lastPieceIndex. Use strictly increasing end indexes; finish the final run at lastPieceIndex. No automatic fill or default narration.",
            Some(Code::PartitionArguments) =>
                "Use the supplied schema. Submit operationId, expectedRevision, optional characters, and ordered runs with integer end, short kind n/s/t, speaker ref. No nulls or explanation fields.",
            Some(Code::Identity) if self.compact =>
                "Use only registered character refs from input or declarations in this transaction, unknown or narrator; never a character name. Narration must use narrator. Review suggestions do not declare new characters.",
            Some(Code::FinishArguments) =>
                "Submit expectedRevision as an integer and optional issues array. Each issue has only targetId and suggestion; suggestion has kind, speaker and optional candidates array. Omit candidates when absent; do not send null. Use the supplied expectedSchema; do not add explanation fields.",
            Some(Code::OverlappingSegments) =>
                "Each piece may belong to only one label per batch, even for identical labels. Use conflicts to decide the correct assignment; remove duplicates explicitly. The host never clips, fills or guesses semantics. At most 16 groups are shown; each includes all its overlapping IDs. conflictCount includes every conflicting pair of segment indices.",
            Some(Code::PiecesRequired) =>
                "List at least one exact pN ID in pieces; omitted IDs remain untouched.",
            Some(Code::AmbiguousCandidates) =>
                "Use unknown with at least two distinct registered character IDs/refs, or omit candidates.",
            Some(Code::RevisionConflict) =>
                "Use the current revision; stale patches may only touch pieces unchanged since expectedRevision. Finish must be a separate final call with the latest revision.",
            Some(Code::UnknownPiece) | Some(Code::ReversedRange) =>
                "Use exact pN IDs within validPieceRange; pieces may be unordered. read_source from/to must be increasing. See unknownIds and segmentIndex/characterIndex.",
            Some(Code::ExistingSegmentCrossesPatchBoundary) =>
                "Replace every piece of each touched existing segment; a sparse gap cannot erase its middle.",
            Some(Code::IncompleteDraft) =>
                "Assign explicit pieces for all missingIds (up to 512); missingRanges describe every gap even if missingIdsTruncated is true. Plan the complete repair before checking again, then finish separately.",
            Some(Code::CharacterRefConflict) =>
                "Use fresh unique new: refs; replay an accepted batch with its original operationId and unchanged arguments.",
            Some(Code::IdentityScopeKnownOnly) =>
                "Discovery is disabled; use provided identities or unknown.",
            Some(Code::OperationIdConflict) =>
                "Use a new operationId for changed arguments or a different tool.",
            _ =>
                "Correct the indicated segment/character and protocol fields; rejected batches do not change the draft.",
        });
    }
    #[cfg(test)]
    pub fn call(&mut self, name: &str, args: Value) -> Value {
        let command = Command::decode(self, name, &args);
        self.call_command(name, args, command)
    }
    fn call_command(
        &mut self,
        name: &str,
        args: Value,
        command: std::result::Result<Command, Code>,
    ) -> Value {
        let start = Instant::now();
        let before = self.revision;
        let repairs_before = self.repair_rounds;
        let result = self.execute(name, args.clone(), command);
        self.calls += 1;
        let mut value = match result {
            Ok(v) => v,
            Err(e) => {
                let mut v = json!({"ok":false,"error":code(&e),"revision":self.revision});
                if let Some(rejection) = e.downcast_ref::<Rejection>()
                    && let Some(details) = rejection.details.as_object()
                {
                    for (key, detail) in details {
                        v[key] = detail.clone();
                    }
                }
                v
            }
        };
        let compact_finalizing = self.compact
            && (name == "finish_analysis"
                || (name == "patch_annotations" && args["finalize"] == true));
        if compact_finalizing && value["ok"] != true {
            self.first_check_valid.get_or_insert(false);
        }
        if value["ok"] != true {
            self.feedback(&args, &mut value);
        }
        if value["ok"] != true
            && (matches!(name, "check_draft" | "finish_analysis") || compact_finalizing)
            && repairs_before == self.repair_rounds
            && self.repair_rounds < MAX_REPAIR_ROUNDS
        {
            self.repair_rounds += 1;
        }
        if compact_finalizing {
            value["repairRounds"] = json!(self.repair_rounds);
        }
        self.record_call(name, &value, before, start);
        value
    }
    pub(super) fn record_call(&mut self, name: &str, value: &Value, before: u64, start: Instant) {
        self.logs.push(audit::Audit::observe(
            name,
            value,
            before,
            self.revision,
            start.elapsed().as_secs_f64() * 1000.0,
        ));
    }
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ReadSource {
    from: String,
    to: String,
}
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CheckDraft {}

pub(super) fn definitions() -> Vec<(&'static str, &'static str, Value)> {
    static DEFINITIONS: std::sync::LazyLock<Vec<(&str, &str, Value)>> = std::sync::LazyLock::new(
        || {
            vec![
                (
                    "read_source",
                    "Read immutable original pieces and their exact IDs; no draft changes.",
                    args_schema::<ReadSource>(),
                ),
                (
                    "propose_characters",
                    "Atomically append a batch of unconfirmed characters with unique new: refs and evidence; returns characterRefs mapping to canonical IDs. Stale revisions are allowed, future revisions and reused refs are rejected. Available only when identity discovery is explicitly allowed; names never merge identities.",
                    args_schema::<Proposal>(),
                ),
                (
                    "patch_annotations",
                    "Atomically assign each segment label to its explicit pieces IDs (unordered, non-adjacent allowed). Only consecutive supplied IDs become coordinate ranges; no expansion, fill or semantic guessing. Every piece may appear only once in the entire batch, even within or between identical labels. Duplicate assignments reject the whole batch and report up to 16 conflict groups. Stale revisions require unchanged target pieces. Existing segments cannot be partially overwritten. Returns revision or actionable validation error; no partial write.",
                    args_schema::<Patch>(),
                ),
                (
                    "check_draft",
                    "Check complete source coverage and report missing piece IDs. It cannot certify semantic correctness.",
                    args_schema::<CheckDraft>(),
                ),
                (
                    "finish_analysis",
                    "Finalize a structurally valid draft; if incomplete returns missing IDs for repair. For review submit issues referring to candidate rN IDs without changing candidate. Call separately as the final operation with the latest revision. Never publishes or confirms human state.",
                    args_schema::<Finish>(),
                ),
            ]
        },
    );
    DEFINITIONS.clone()
}

#[cfg(test)]
#[path = "agent_core_test.rs"]
mod tests;

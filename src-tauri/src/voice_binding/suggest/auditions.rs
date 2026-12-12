//! Casting approval validates the exact inputs later passed to Studio.
mod execution;
mod retention;

pub(super) use retention::mark_published;
pub(crate) use retention::recover_assets;

pub(crate) use execution::approval_for_run;
pub(super) use execution::{Resume, resume};

use super::super::{catalog::CatalogView, types::*};
use crate::engine::{InferenceDevice, ModelEntry, ResourceState, designs::DesignEngineEntry};
use crate::voices::studio::{StudioRequest, VoiceSelection, commands::validate_text};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use tauri::Manager;

const MAX_ITEMS: usize = 32;
const MAX_TEXT_CHARS: usize = 500;
const PROPOSAL_DESCRIPTION: &str = "Request approval to preview the first voice candidate or design per target. Each voiceCandidates element is an object with a nested voice copied from the catalog. Supply fallbackText keyed by target for targets without dialogue. Call this alone and wait for the decision and results before finish_casting.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Plan {
    pub character_digest: String,
    pub catalog_digest: String,
    pub items: Vec<Item>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Item {
    pub id: String,
    pub target: BindingTarget,
    pub target_name: String,
    pub source: Source,
    pub text: String,
    pub resource: ResourceState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Source {
    Directory {
        voice: VoiceRef,
        label: String,
        backend: String,
        model: String,
        device: InferenceDevice,
    },
    Design {
        engine: String,
        description: String,
        device: InferenceDevice,
    },
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub id: String,
    pub text: String,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub(super) enum InvalidPlan {
    #[error("invalid_audition_plan")]
    Plan,
    #[error("unknown_audition_item")]
    Item,
    #[error("stale_audition_plan")]
    Stale,
    #[error("audition_resource_unavailable")]
    Resource,
    #[error("invalid_audition_input")]
    Input,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Proposal {
    /// Up to 32 distinct targets. The host uses the first candidate or, when there are no candidates, the design draft.
    #[schemars(length(min = 1, max = MAX_ITEMS))]
    pub targets: Vec<super::draft::FinishTarget>,
    /// Short audition lines keyed by the exact target string. Required for an audition target without supplied dialogue evidence, including narrator.
    #[serde(default)]
    pub fallback_text: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(tag = "decision", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Decision {
    Approve { items: Vec<Selection> },
    Reject { feedback: String },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Receipt {
    Approved { attempts: Vec<Attempt> },
    Rejected { feedback: String },
}

pub(super) fn initial_approval_rejected(
    row: &crate::database::entity::ai_interrupt::Model,
) -> bool {
    row.request["reason"] == APPROVAL_REASON
        && row.request["metadata"]["retry"] != true
        && row.response.as_ref().is_some_and(|response| {
            matches!(
                serde_json::from_value::<Receipt>(response["castingReceipt"].clone()),
                Ok(Receipt::Rejected { .. })
            )
        })
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Attempt {
    pub id: String,
    pub item: String,
    pub request: StudioRequest,
}

pub(super) struct Inventory<'a> {
    pub character_digest: &'a str,
    pub catalog: &'a CatalogSnapshot,
    pub models: &'a [ModelEntry],
    pub designers: &'a [DesignEngineEntry],
}

pub(super) fn interrupt(
    id: &str,
    tool_call: &str,
    plan: &Plan,
) -> Result<ag_ui::Interrupt, crate::ai::AiError> {
    let serde_json::Value::Object(schema) = schemars::schema_for!(Decision).to_value() else {
        return Err(crate::ai::AiError::StorageFailed);
    };
    let plan = serde_json::to_value(plan).map_err(|_| crate::ai::AiError::StorageFailed)?;
    let mut interrupt = ag_ui::Interrupt::new(id, APPROVAL_REASON)
        .with_tool_call_id(tool_call)
        .with_response_schema(schema);
    interrupt.metadata = Some(ag_ui::JsonObject::from_iter([(
        "castingAuditionPlan".into(),
        plan,
    )]));
    Ok(interrupt)
}

impl Proposal {
    pub(super) fn prepare(
        &self,
        input: &StoredCastingInput,
        suggestion: &StoredCastingSuggestion,
        inventory: &Inventory<'_>,
    ) -> Result<Plan, InvalidPlan> {
        if suggestion.targets.len() > MAX_ITEMS {
            return Err(InvalidPlan::Plan);
        }
        prepare(input, suggestion, &self.fallback_text, inventory)
    }
}

impl Plan {
    pub(super) fn authorize(
        &self,
        decision: Decision,
        current: &Inventory<'_>,
    ) -> Result<Receipt, InvalidPlan> {
        match decision {
            Decision::Approve { items } => {
                let attempts = self
                    .approved_requests(&items, current)?
                    .into_iter()
                    .map(|(item, request)| Attempt {
                        id: uuid::Uuid::new_v4().to_string(),
                        item,
                        request,
                    })
                    .collect();
                Ok(Receipt::Approved { attempts })
            }
            Decision::Reject { feedback } => {
                let feedback = feedback.trim();
                if feedback.len() > 4096 || feedback.contains('\0') {
                    return Err(InvalidPlan::Input);
                }
                Ok(Receipt::Rejected {
                    feedback: feedback.to_owned(),
                })
            }
        }
    }

    pub(super) fn approved_requests(
        &self,
        selected: &[Selection],
        current: &Inventory<'_>,
    ) -> Result<Vec<(String, StudioRequest)>, InvalidPlan> {
        if self.character_digest != current.character_digest
            || self.catalog_digest != current.catalog.digest()
        {
            return Err(InvalidPlan::Stale);
        }
        if selected.is_empty() || selected.len() > self.items.len() {
            return Err(InvalidPlan::Plan);
        }
        let mut seen = BTreeSet::new();
        let catalog = CatalogView::from_snapshot(current.catalog);
        selected
            .iter()
            .map(|selection| {
                let item = self
                    .items
                    .iter()
                    .find(|item| item.id == selection.id && seen.insert(&item.id))
                    .ok_or(InvalidPlan::Item)?;
                let (request, resource) = item.request(selection.text.trim(), current, &catalog)?;
                if resource != ResourceState::Ready {
                    return Err(InvalidPlan::Resource);
                }
                Ok((item.id.clone(), request))
            })
            .collect()
    }
}

impl Item {
    fn request(
        &self,
        text: &str,
        inventory: &Inventory<'_>,
        catalog: &CatalogView,
    ) -> Result<(StudioRequest, ResourceState), InvalidPlan> {
        validate_text(text).map_err(|_| InvalidPlan::Input)?;
        match &self.source {
            Source::Directory {
                voice,
                backend,
                model,
                device,
                ..
            } => {
                use super::super::catalog::VoiceValidity;
                if catalog.evaluate(voice) != VoiceValidity::Valid {
                    return Err(InvalidPlan::Stale);
                }
                let entry = inventory
                    .models
                    .iter()
                    .find(|entry| entry.backend == *backend && entry.model == *model)
                    .filter(|entry| entry.available_devices.contains(device))
                    .ok_or(InvalidPlan::Resource)?;
                let voice = match voice {
                    VoiceRef::Library { id } if entry.capabilities.reference_cloning => {
                        VoiceSelection::Library { id: id.clone() }
                    }
                    VoiceRef::Preset {
                        backend: b,
                        model: m,
                        voice,
                    } if b == backend && m == model => VoiceSelection::Preset {
                        voice: voice.clone(),
                    },
                    _ => return Err(InvalidPlan::Stale),
                };
                Ok((
                    StudioRequest::Audition {
                        backend: backend.clone(),
                        model: model.clone(),
                        device: *device,
                        voice,
                        text: text.to_owned(),
                        style: None,
                    },
                    entry.resource.clone(),
                ))
            }
            Source::Design {
                engine,
                description,
                device,
            } => {
                let entry = inventory
                    .designers
                    .iter()
                    .find(|entry| entry.id == *engine && entry.devices.contains(device))
                    .ok_or(InvalidPlan::Resource)?;
                validate_design_prompt(description).map_err(|_| InvalidPlan::Input)?;
                if text.chars().count() > entry.text_max_chars as usize
                    || description.contains('\0')
                    || description.len() > entry.description_max_bytes as usize
                    || entry
                        .description_max_chars
                        .is_some_and(|max| description.chars().count() > max as usize)
                    || entry.forbid_parentheses && description.contains(['(', ')', '（', '）'])
                {
                    return Err(InvalidPlan::Input);
                }
                Ok((
                    StudioRequest::Design {
                        engine: engine.clone(),
                        description: description.clone(),
                        name: self.target_name.chars().take(64).collect(),
                        device: *device,
                        text: text.to_owned(),
                        seed: None,
                    },
                    entry.resource.clone(),
                ))
            }
        }
    }
}

fn prepare(
    input: &StoredCastingInput,
    suggestion: &StoredCastingSuggestion,
    fallback_text: &std::collections::BTreeMap<String, String>,
    inventory: &Inventory<'_>,
) -> Result<Plan, InvalidPlan> {
    if input.character_digest != inventory.character_digest
        || input.catalog.digest() != inventory.catalog.digest()
    {
        return Err(InvalidPlan::Stale);
    }
    let catalog = CatalogView::from_snapshot(inventory.catalog);
    let mut items = Vec::new();
    for entry in &suggestion.targets {
        let target = &entry.target;
        let (name, excerpt) = match target {
            BindingTarget::Narrator if input.narrator => ("旁白", None),
            BindingTarget::Character { character_id } => {
                let character = input
                    .characters
                    .iter()
                    .find(|character| &character.character_id == character_id)
                    .ok_or(InvalidPlan::Item)?;
                let excerpt = character
                    .evidence
                    .iter()
                    .map(|evidence| evidence.excerpt.trim())
                    .find(|excerpt| !excerpt.is_empty());
                (character.display_name.as_str(), excerpt)
            }
            _ => return Err(InvalidPlan::Item),
        };
        let source = if let Some(candidate) = entry.voice_candidates.first() {
            let eligible = inventory.models.iter().filter(|model| {
                !model.available_devices.is_empty()
                    && match &candidate.voice {
                        VoiceRef::Library { .. } => model.capabilities.reference_cloning,
                        VoiceRef::Preset {
                            backend,
                            model: name,
                            ..
                        } => model.backend == *backend && model.model == *name,
                    }
            });
            let model = eligible
                .min_by_key(|model| {
                    (
                        model.resource != ResourceState::Ready,
                        &model.backend,
                        &model.model,
                    )
                })
                .ok_or(InvalidPlan::Resource)?;
            Source::Directory {
                voice: candidate.voice.clone(),
                label: candidate.label.clone(),
                backend: model.backend.clone(),
                model: model.model.clone(),
                device: model.available_devices[0],
            }
        } else if let Some(design) = &entry.design {
            let selected = inventory
                .designers
                .iter()
                .filter(|entry| {
                    !entry.devices.is_empty()
                        && design
                            .engine
                            .as_ref()
                            .is_none_or(|engine| *engine == entry.id)
                })
                .min_by_key(|entry| (!entry.ready, &entry.id))
                .ok_or(InvalidPlan::Resource)?;
            Source::Design {
                engine: selected.id.clone(),
                description: design.prompt.clone(),
                device: selected.devices[0],
            }
        } else {
            continue;
        };
        let max_chars = match &source {
            Source::Directory { .. } => MAX_TEXT_CHARS,
            Source::Design { engine, .. } => inventory
                .designers
                .iter()
                .find(|entry| &entry.id == engine)
                .ok_or(InvalidPlan::Resource)?
                .text_max_chars
                .min(MAX_TEXT_CHARS as u32) as usize,
        };
        let text = match excerpt {
            Some(excerpt) => excerpt.chars().take(max_chars).collect(),
            None => fallback_text
                .get(&target.storage_key())
                .ok_or(InvalidPlan::Input)?
                .trim()
                .to_owned(),
        };
        let mut item = Item {
            id: uuid::Uuid::new_v4().to_string(),
            target: target.clone(),
            target_name: name.to_owned(),
            source,
            text,
            resource: ResourceState::Ready,
        };
        item.resource = item.request(&item.text, inventory, &catalog)?.1;
        items.push(item);
    }
    if items.is_empty() {
        return Err(InvalidPlan::Plan);
    }
    Ok(Plan {
        character_digest: input.character_digest.clone(),
        catalog_digest: input.catalog.digest(),
        items,
    })
}

pub(crate) const APPROVAL_REASON: &str = "casting_audition_approval";

fn approval_plan(request: &serde_json::Value) -> Result<Plan, crate::ai::AiError> {
    serde_json::from_value(request["metadata"]["castingAuditionPlan"].clone())
        .map_err(|_| crate::ai::AiError::StorageFailed)
}

fn approval_decision(answer: &ag_ui::ResumeEntry) -> Result<Decision, crate::ai::AiError> {
    use crate::ai::AiError;
    if answer.status != ag_ui::ResumeStatus::Resolved {
        return Err(AiError::InvalidRequest);
    }
    serde_json::from_value(answer.payload.clone().ok_or(AiError::InvalidRequest)?)
        .map_err(|_| AiError::InvalidRequest)
}

pub(crate) async fn approval_receipt(
    resources: &ApprovalInventory,
    tx: &impl sea_orm::ConnectionTrait,
    interrupt: &crate::database::entity::ai_interrupt::Model,
    answer: &ag_ui::ResumeEntry,
) -> Result<serde_json::Value, crate::ai::AiError> {
    use crate::ai::AiError;
    use sea_orm::EntityTrait;
    let plan = approval_plan(&interrupt.request)?;
    let decision = approval_decision(answer)?;
    let cast = crate::database::entity::casting_input::Entity::find_by_id(&interrupt.run_id)
        .one(tx)
        .await?
        .ok_or(AiError::Conflict)?;
    let digest = super::current_character_digest(tx, &cast.project_id)
        .await
        .map_err(|_| AiError::StorageFailed)?;
    let receipt = plan
        .authorize(
            decision,
            &Inventory {
                character_digest: &digest,
                catalog: &resources.catalog,
                models: &resources.models,
                designers: &resources.designers,
            },
        )
        .map_err(|error| match error {
            InvalidPlan::Stale => AiError::Conflict,
            InvalidPlan::Resource => AiError::ConfigurationUnavailable,
            _ => AiError::InvalidRequest,
        })?;
    serde_json::to_value(receipt).map_err(|_| AiError::StorageFailed)
}

pub(crate) struct ApprovalInventory {
    pub models: Vec<ModelEntry>,
    pub designers: Vec<DesignEngineEntry>,
    pub catalog: CatalogSnapshot,
}

pub(crate) async fn read_approval_inventory(
    app: &tauri::AppHandle,
    answers: &[ag_ui::ResumeEntry],
    pending: &[crate::database::entity::ai_interrupt::Model],
) -> Result<Option<ApprovalInventory>, crate::ai::AiError> {
    let mut sources = Vec::new();
    let mut casting = false;
    for row in pending
        .iter()
        .filter(|row| row.request["reason"] == APPROVAL_REASON)
    {
        let Some(answer) = answers.iter().find(|answer| answer.interrupt_id == row.id) else {
            continue;
        };
        casting = true;
        if let Decision::Approve { items } = approval_decision(answer)? {
            let plan = approval_plan(&row.request)?;
            sources.extend(plan.items.into_iter().filter_map(|item| {
                items
                    .iter()
                    .any(|selection| selection.id == item.id)
                    .then_some(item.source)
            }));
        }
    }
    if casting {
        Ok(Some(read_selected_inventory(app, sources.iter()).await?))
    } else {
        Ok(None)
    }
}

async fn read_selected_inventory(
    app: &tauri::AppHandle,
    sources: impl IntoIterator<Item = &Source>,
) -> Result<ApprovalInventory, crate::ai::AiError> {
    use crate::ai::AiError;
    let mut keys = BTreeSet::new();
    let mut needs_design = false;
    for source in sources {
        match source {
            Source::Directory { backend, model, .. } => {
                keys.insert((backend.clone(), model.clone()));
            }
            Source::Design { .. } => needs_design = true,
        }
    }
    let app_for_models = app.clone();
    let models = async move {
        if keys.is_empty() {
            return Ok(vec![]);
        }
        tauri::async_runtime::spawn_blocking(move || {
            let state = app_for_models.state::<crate::engine::EngineState>();
            tauri::async_runtime::block_on(crate::engine::catalog::list_matching_models(
                &state,
                |backend, model| keys.iter().any(|(b, m)| b == backend && m == model),
            ))
        })
        .await
        .map_err(|_| AiError::StorageFailed)?
        .map_err(|_| AiError::StorageFailed)
    };
    let designers = async {
        if needs_design {
            crate::engine::designs::list_design_engines(app.clone())
                .await
                .map_err(|_| AiError::StorageFailed)
        } else {
            Ok(vec![])
        }
    };
    let (models, designers, catalog) =
        tokio::join!(models, designers, super::super::catalog::read(app.clone()),);
    Ok(ApprovalInventory {
        models: models?,
        designers: designers?,
        catalog: catalog.map_err(|_| AiError::StorageFailed)?,
    })
}

pub(crate) async fn read_inventory(
    app: &tauri::AppHandle,
) -> Result<ApprovalInventory, crate::ai::AiError> {
    use crate::ai::AiError;
    let (models, designers, catalog) = tokio::join!(
        crate::engine::commands::list_models(app.clone(), None, None),
        crate::engine::designs::list_design_engines(app.clone()),
        super::super::catalog::read(app.clone()),
    );
    Ok(ApprovalInventory {
        models: models.map_err(|_| AiError::StorageFailed)?,
        designers: designers.map_err(|_| AiError::StorageFailed)?,
        catalog: catalog.map_err(|_| AiError::StorageFailed)?,
    })
}

#[derive(Clone)]
pub(super) struct ApprovalTool {
    app: Option<tauri::AppHandle>,
    db: sea_orm::DatabaseConnection,
    lease: crate::ai::runs::Lease,
    draft: super::draft::SharedDraft,
    dispatch: crate::ai::dispatch::ToolDispatch,
}

pub(super) fn register(
    tools: &mut rig_agent::tool::ToolSet,
    app: Option<&tauri::AppHandle>,
    db: &sea_orm::DatabaseConnection,
    lease: &crate::ai::runs::Lease,
    draft: &super::draft::SharedDraft,
    dispatch: &crate::ai::dispatch::ToolDispatch,
) {
    if let Some(app) = app {
        tools.add_tool(ApprovalTool {
            app: Some(app.clone()),
            db: db.clone(),
            lease: lease.clone(),
            draft: draft.clone(),
            dispatch: dispatch.clone(),
        });
    }
}

impl rig_core::tool::Tool for ApprovalTool {
    const NAME: &'static str = "propose_auditions";
    type Args = crate::ai::tool_input::Invocation<Proposal>;
    type Output = serde_json::Value;
    type Error = crate::ai::AiError;

    fn description(&self) -> String {
        PROPOSAL_DESCRIPTION.into()
    }

    fn parameters(&self) -> serde_json::Value {
        rig_core::tool::args_schema::<Proposal>()
    }

    async fn call(
        &self,
        _: &mut rig_core::tool::ToolContext,
        input: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        use crate::ai::AiError;
        use sea_orm::EntityTrait;
        let call = self.dispatch.accepted(Self::NAME, &input.raw).await?;
        let proposal = match input.arguments {
            Ok(proposal) => proposal,
            Err(()) => {
                let mut draft = self.draft.lock().map_err(|_| AiError::StorageFailed)?;
                return Ok(draft.reject_arguments(
                    "invalid_audition_plan",
                    &input.raw,
                    self.parameters(),
                ));
            }
        };
        use crate::database::entity::{ai_interrupt, ai_run};
        use sea_orm::QuerySelect;
        use sea_orm::{ColumnTrait, QueryFilter};
        let run = ai_run::Entity::find_by_id(self.lease.run_id())
            .one(&self.db)
            .await?
            .ok_or(AiError::StorageFailed)?;
        // A retry or approval continuation retains the original triggering message.
        let attempts = ai_run::Entity::find()
            .select_only()
            .column(ai_run::Column::Id)
            .filter(ai_run::Column::SessionId.eq(run.session_id))
            .filter(ai_run::Column::TriggerMessageId.eq(run.trigger_message_id));
        use sea_orm::QueryTrait;
        let rejected = ai_interrupt::Entity::find()
            .filter(ai_interrupt::Column::RunId.in_subquery(attempts.into_query()))
            .all(&self.db)
            .await?
            .into_iter()
            .filter(initial_approval_rejected)
            .count();
        if rejected >= super::draft::MAX_REJECTIONS as usize {
            self.draft
                .lock()
                .map_err(|_| AiError::StorageFailed)?
                .invalidate();
            return Ok(serde_json::json!({"ok": false, "error": "audition_rejection_limit"}));
        }
        let ApprovalInventory {
            models,
            designers,
            catalog,
        } = read_inventory(self.app.as_ref().ok_or(AiError::ConfigurationUnavailable)?).await?;
        let cast = crate::database::entity::casting_input::Entity::find_by_id(self.lease.run_id())
            .one(&self.db)
            .await?
            .ok_or(AiError::StorageFailed)?;
        let digest = super::current_character_digest(&self.db, &cast.project_id)
            .await
            .map_err(|_| AiError::StorageFailed)?;
        let inventory = Inventory {
            character_digest: &digest,
            catalog: &catalog,
            models: &models,
            designers: &designers,
        };
        let plan = self
            .draft
            .lock()
            .map_err(|_| AiError::StorageFailed)?
            .plan_auditions(proposal, &inventory);
        let plan = match plan {
            Ok(plan) => plan,
            Err(feedback) => return Ok(feedback),
        };
        persist_proposal(&self.db, &self.lease, &call, &plan).await
    }
}

async fn persist_proposal(
    db: &sea_orm::DatabaseConnection,
    lease: &crate::ai::runs::Lease,
    call: &crate::ai::dispatch::Call,
    plan: &Plan,
) -> Result<serde_json::Value, crate::ai::AiError> {
    use crate::ai::{AiError, interrupts, runs, tools};
    use sea_orm::TransactionTrait;
    let id = uuid::Uuid::new_v4().to_string();
    let output = serde_json::json!({"ok": true, "status": "waiting", "interruptId": id});
    let tx = db.begin().await?;
    interrupts::persist(&tx, lease, interrupt(&id, &call.id, plan)?).await?;
    if !tools::complete(
        &tx,
        lease,
        &call.message_id,
        &call.id,
        output.clone(),
        false,
        None,
    )
    .await?
    {
        return Err(AiError::Conflict);
    }
    runs::commit(tx, lease).await?;
    Ok(output)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub id: String,
    pub target: BindingTarget,
    pub voice: Option<VoiceRef>,
    pub design: Option<DesignDraft>,
    pub candidate: Option<crate::voices::LibraryVoice>,
    pub status: PreviewStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<crate::tts_routing::Artifact>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PreviewStatus {
    Pending,
    Running,
    Interrupted,
    Unapproved,
    Available,
    Failed,
}

fn preview(item: &Item, id: String, status: PreviewStatus) -> Preview {
    let (voice, design) = match &item.source {
        Source::Directory { voice, .. } => (Some(voice.clone()), None),
        Source::Design {
            engine,
            description,
            ..
        } => (
            None,
            Some(DesignDraft {
                engine: Some(engine.clone()),
                prompt: description.clone(),
            }),
        ),
    };
    Preview {
        id,
        target: item.target.clone(),
        voice,
        design,
        candidate: None,
        status,
        feedback: None,
    }
}

pub(crate) fn audio_path(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<std::path::PathBuf, BindingError> {
    let id = uuid::Uuid::parse_str(id).map_err(|_| BindingError::InvalidData)?;
    Ok(crate::storage::data(app)
        .join("casting-previews")
        .join(format!("{id}.wav")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::ModelCapabilities;
    use crate::voice_binding::suggest::draft::{Draft, tests as fixtures};
    use serde_json::json;

    #[test]
    fn proposal_and_finish_describe_the_same_candidate_objects() {
        use super::super::draft::Finish;
        use rig_core::tool::args_schema;
        let proposal = args_schema::<Proposal>();
        let finish = args_schema::<Finish>();
        let target = &proposal["properties"]["targets"]["items"];
        assert_eq!(target, &finish["properties"]["targets"]["items"]);
        assert_eq!(proposal["properties"]["targets"]["maxItems"], MAX_ITEMS);
        let candidates = &target["properties"]["voiceCandidates"];
        assert_eq!(candidates["items"]["type"], "object");
        assert_eq!(candidates["items"]["required"], json!(["voice"]));
        let variants = &candidates["items"]["properties"]["voice"]["oneOf"];
        assert_eq!(variants[0]["properties"]["kind"]["const"], "library");
        assert_eq!(variants[1]["properties"]["kind"]["const"], "preset");
        for example in candidates["examples"][0].as_array().unwrap() {
            let args = json!({"targets": [{"target": "narrator", "voiceCandidates": [example]}]});
            assert!(serde_json::from_value::<Proposal>(args.clone()).is_ok());
            assert!(serde_json::from_value::<Finish>(args).is_ok());
        }
    }

    #[test]
    fn malformed_and_unknown_voice_proposals_share_the_repair_budget() {
        use super::super::draft::MAX_REJECTIONS;
        use crate::ai::tool_input::Invocation;
        use rig_core::tool::args_schema;

        let input = fixtures::input();
        let mut draft = Draft::new(input.clone());
        let inventory = Inventory {
            character_digest: &input.character_digest,
            catalog: &input.catalog,
            models: &[],
            designers: &[],
        };
        let args: Invocation<Proposal> = serde_json::from_value(json!({
        "targets": [{"target": "character:hero", "voiceCandidates": ["private invalid voice name"]}]
    }))
    .unwrap();
        assert!(args.arguments.is_err());
        for attempt in 1..MAX_REJECTIONS {
            let result = draft.reject_arguments(
                "invalid_audition_plan",
                &args.raw,
                args_schema::<Proposal>(),
            );
            assert_eq!(result["path"], "targets[0].voiceCandidates[0]");
            assert!(result["candidateExamples"].is_array());
            assert!(!result.to_string().contains("private invalid"));
            assert_eq!(result["repairsRemaining"], MAX_REJECTIONS - attempt);
            assert!(!draft.terminal());
        }
        let proposal = serde_json::from_value(json!({
            "targets": [{"target": "character:hero", "voiceCandidates": [
                {"voice": {"kind": "library", "id": "unknown"}}
            ]}]
        }))
        .unwrap();
        let result = draft.plan_auditions(proposal, &inventory).unwrap_err();
        assert_eq!(result["rejected"][0]["target"], "character:hero");
        assert_eq!(result["rejected"][0]["reason"], "unknown_voice");
        assert_eq!(result["repairsRemaining"], 0);
        assert!(draft.terminal());
        assert!(draft.result().is_none());
    }

    #[tokio::test]
    async fn shared_hook_records_three_bad_proposals_and_stops_the_model_loop() {
        use super::super::{CastingPolicy, draft};
        use crate::{
            ai::{
                self,
                dispatch::ToolDispatch,
                hook::Hook,
                messages::{MessagePart, ToolState},
                output::Output,
            },
            novel_import::splitting::test_support::fixture_saved,
        };
        use rig_agent::tool::ToolSet;
        use rig_core::test_utils::{MockCompletionModel, MockTurn};
        use tokio_util::sync::CancellationToken;

        let args = json!({"targets":[{"target":"narrator","voiceCandidates":["only a label"]}]});
        let model = MockCompletionModel::from_turns((0..3).map(|index| {
            MockTurn::tool_call(format!("call-{index}"), "propose_auditions", args.clone())
        }));
        let (_root, db, _, root_lease) = fixture_saved().await;
        let lease = root_lease;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        let dispatch = ToolDispatch::new(db.clone(), lease.clone());
        let draft = draft::shared(fixtures::input());
        let token = CancellationToken::new();
        let hook = Hook::new(
            CastingPolicy {
                draft: draft.clone(),
            },
            Some((output, dispatch.clone())),
            token.clone(),
        );
        let tools = ToolSet::from_tools(vec![ApprovalTool {
            app: None,
            db: db.clone(),
            lease: lease.clone(),
            draft: draft.clone(),
            dispatch,
        }]);
        let _ = ai::ecs::execute(
            ai::ecs::Request {
                app: None,
                model: model.clone().erase(),
                tools,
                instructions: "提交试听计划。".into(),
                prompt: "提交试听计划".into(),
                history: Vec::new(),
                session: None,
                run_id: None,
                output: None,
                token: token.child_token(),
                max_output: None,
                max_requests: 40,
                subagents: false,
                compact: false,
                streaming: false,
                context_window: None,
            },
            hook,
        )
        .await;
        assert!(draft.lock().unwrap().failed());
        assert_eq!(model.request_count(), 3);
        assert!(
            ai::interrupts::pending(&db, lease.session_id())
                .await
                .unwrap()
                .is_empty()
        );
        let history = ai::history_page(&db, lease.session_id(), None, 100)
            .await
            .unwrap();
        let receipts = history
            .messages
            .iter()
            .flat_map(|msg| msg.parts.parts())
            .filter_map(|part| match part {
                MessagePart::Tool {
                    name,
                    state: ToolState::Failed,
                    output: Some(output),
                    ..
                } if name == "propose_auditions" => Some(output),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(receipts.len(), 3);
        for (index, receipt) in receipts.into_iter().enumerate() {
            assert_eq!(receipt["path"], "targets[0].voiceCandidates[0]");
            assert_eq!(receipt["repairsRemaining"], 2 - index);
        }
    }

    #[tokio::test]
    #[ignore = "requires CASTGLEAN_CASTING_ACCEPTANCE with an explicitly selected configured model"]
    async fn configured_model_proposes_valid_auditions() {
        use super::super::draft::prompt;
        use rig_core::tool::args_schema;
        use rig_core::{
            completion::{CompletionRequest, ToolDefinition},
            message::ToolName,
        };
        let settings = std::env::var("CASTGLEAN_CASTING_ACCEPTANCE").unwrap();
        let (configured, identity, limit) =
            crate::llm::test_support::experiment_model(&serde_json::from_str(&settings).unwrap())
                .unwrap();
        let input = fixtures::input();
        let mut draft = Draft::new(input.clone());
        let name = ToolName::new("propose_auditions").unwrap();
        let request = CompletionRequest::new(format!(
        "请为角色小明从音色库选一个音色，并为旁白从预置音色选一个音色，提交试听审批。数据如下\n{}",
        draft.payload()
    ))
    .preamble(format!("{}\n先提交试听审批，等待用户决定。", prompt()))
    .max_tokens(u64::from(limit.unwrap_or(4096)))
    .tool(ToolDefinition::new(
        name.clone(),
        PROPOSAL_DESCRIPTION,
        args_schema::<Proposal>(),
    ));
        let response = crate::llm::complete(&configured, request).await.unwrap();
        let calls: Vec<_> = response.tool_calls().collect();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].function.name, name);
        let proposal: Proposal =
            serde_json::from_value(serde_json::to_value(&calls[0].function.arguments).unwrap())
                .unwrap();
        let preset_entry = &input.catalog.presets[0];
        let mut preset = model(&preset_entry.model, ResourceState::Ready);
        preset.backend.clone_from(&preset_entry.backend);
        preset.capabilities.reference_cloning = false;
        preset.capabilities.preset = true;
        let inventory = Inventory {
            character_digest: &input.character_digest,
            catalog: &input.catalog,
            models: &[model("clone-test", ResourceState::Ready), preset],
            designers: &[],
        };
        let plan = draft.plan_auditions(proposal, &inventory).unwrap();
        assert_eq!(plan.items.len(), 2);
        assert!(plan.items.iter().any(|item| matches!(
            item.source,
            Source::Directory {
                voice: VoiceRef::Library { .. },
                ..
            }
        )));
        assert!(plan.items.iter().any(|item| matches!(
            item.source,
            Source::Directory {
                voice: VoiceRef::Preset { .. },
                ..
            }
        )));
        println!(
            "{} produced one valid proposal with library and preset previews",
            identity["modelId"]
        );
    }

    fn model(name: &str, resource: ResourceState) -> ModelEntry {
        ModelEntry {
            backend: "cpu".into(),
            model: name.into(),
            name: name.into(),
            compiled_devices: vec![InferenceDevice::Cpu],
            available_devices: vec![InferenceDevice::Cpu],
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: ModelCapabilities {
                preset: false,
                reference_cloning: true,
                style: false,
            },
            voices: 0,
            resource,
            unavailable_reason: None,
        }
    }

    #[test]
    fn library_preview_freezes_ready_clone_model_and_evidence() {
        let input = fixtures::input();
        let mut draft = Draft::new(input.clone());
        let models = [
            model(
                "first",
                ResourceState::Missing {
                    missing_bytes: 42.0,
                },
            ),
            model("ready", ResourceState::Ready),
        ];
        let mut inventory = Inventory {
            character_digest: &input.character_digest,
            catalog: &input.catalog,
            models: &models,
            designers: &[],
        };
        let proposal = |target: &str| Proposal {
            targets: fixtures::finish(target).targets,
            fallback_text: Default::default(),
        };
        assert_eq!(
            draft
                .plan_auditions(proposal("character:unknown"), &inventory)
                .unwrap_err()["error"],
            "unknown_target"
        );
        let plan = draft
            .plan_auditions(proposal("character:hero"), &inventory)
            .unwrap();
        let wire = interrupt("approval", "tool", &plan).unwrap();
        let wire = serde_json::to_value(&wire).unwrap();
        assert_eq!(wire["reason"], "casting_audition_approval");
        let plan: Plan =
            serde_json::from_value(wire["metadata"]["castingAuditionPlan"].clone()).unwrap();
        let item = &plan.items[0];
        assert_eq!(item.text, "「公开合成台词」");
        assert!(
            matches!(&item.source, Source::Directory { label, model, .. }
            if label == "低沉男声" && model == "ready")
        );
        let answer = |id: &str| {
            [Selection {
                id: id.into(),
                text: "已修改的试听文本".into(),
            }]
        };
        let receipt = plan
            .authorize(
                Decision::Approve {
                    items: answer(&item.id).into(),
                },
                &inventory,
            )
            .unwrap();
        let Receipt::Approved { attempts } = receipt else {
            panic!("expected approval")
        };
        assert_eq!(attempts[0].item, item.id);
        assert!(
            matches!(&attempts[0].request, StudioRequest::Audition { model, text, .. }
            if model == "ready" && text == "已修改的试听文本")
        );
        assert!(matches!(
            plan.authorize(Decision::Reject { feedback: " 修改声音 ".into() }, &inventory).unwrap(),
            Receipt::Rejected { feedback } if feedback == "修改声音"
        ));
        assert_eq!(
            plan.approved_requests(&answer("unknown"), &inventory)
                .unwrap_err(),
            InvalidPlan::Item
        );

        let unavailable = [model(
            "ready",
            ResourceState::Missing {
                missing_bytes: 10.0,
            },
        )];
        inventory.models = &unavailable;
        assert_eq!(
            plan.approved_requests(&answer(&item.id), &inventory)
                .unwrap_err(),
            InvalidPlan::Resource
        );
        inventory.character_digest = "changed";
        assert_eq!(
            plan.approved_requests(&answer(&item.id), &inventory)
                .unwrap_err(),
            InvalidPlan::Stale
        );
    }

    #[test]
    fn design_limits_apply_to_edited_text_and_description() {
        let input = fixtures::input();
        let inventory = Inventory {
            character_digest: &input.character_digest,
            catalog: &input.catalog,
            models: &[],
            designers: &[DesignEngineEntry {
                id: "designer".into(),
                name: "Designer".into(),
                devices: vec![InferenceDevice::Cpu],
                ready: true,
                resource: ResourceState::Ready,
                missing_bytes: 0.0,
                reuses_synthesis_model: false,
                text_max_chars: 3,
                description_max_chars: Some(10),
                description_max_bytes: 30,
                forbid_parentheses: true,
            }],
        };
        let mut draft = Draft::new(input.clone());
        let mut submission = fixtures::finish("character:hero");
        submission.targets[0].voice_candidates.clear();
        submission.targets[0].design = Some(super::super::draft::FinishDesign {
            engine: Some("designer".into()),
            prompt: "温和".into(),
        });
        let plan = draft
            .plan_auditions(
                Proposal {
                    targets: submission.targets,
                    fallback_text: Default::default(),
                },
                &inventory,
            )
            .unwrap();
        assert_eq!(plan.items[0].text.chars().count(), 3);
        let answer = [Selection {
            id: plan.items[0].id.clone(),
            text: "四字文本".into(),
        }];
        assert_eq!(
            plan.approved_requests(&answer, &inventory).unwrap_err(),
            InvalidPlan::Input
        );
    }

    #[tokio::test]
    async fn approval_interrupt_is_atomic_with_the_tool_receipt() {
        use crate::{
            ai::{
                self,
                dispatch::ToolDispatch,
                messages::{MessagePart, ToolState},
                output::Output,
            },
            novel_import::splitting::test_support::fixture_saved,
        };
        use sea_orm::{ConnectionTrait, TransactionTrait};

        let (_root, db, _, root_lease) = fixture_saved().await;
        let lease = root_lease;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        let dispatch = ToolDispatch::new(db.clone(), lease.clone());
        let args = json!({});
        dispatch
            .begin(
                &output.id().await.unwrap(),
                "call",
                "propose_auditions",
                args.clone(),
            )
            .await
            .unwrap();
        let call = dispatch.accepted("propose_auditions", &args).await.unwrap();
        let plan = Plan {
            character_digest: "characters".into(),
            catalog_digest: "catalog".into(),
            items: vec![],
        };

        // Fail after interrupt insertion, while writing the tool receipt.
        db.execute_unprepared("CREATE TRIGGER fail_receipt BEFORE UPDATE ON ai_messages BEGIN SELECT RAISE(ABORT, 'receipt fault'); END").await.unwrap();
        assert!(persist_proposal(&db, &lease, &call, &plan).await.is_err());
        assert!(
            ai::interrupts::pending(&db, lease.session_id())
                .await
                .unwrap()
                .is_empty()
        );
        db.execute_unprepared("DROP TRIGGER fail_receipt")
            .await
            .unwrap();

        let receipt = persist_proposal(&db, &lease, &call, &plan).await.unwrap();
        dispatch
            .complete("call", "propose_auditions", &args, receipt.clone(), false)
            .await
            .unwrap();
        let pending = ai::interrupts::pending(&db, lease.session_id())
            .await
            .unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(receipt["interruptId"], pending[0].id);
        assert_eq!(pending[0].request["toolCallId"], call.id);
        let tx = db.begin().await.unwrap();
        assert!(matches!(
            ai::tools::fact(&tx, &lease, &call.message_id, &call.id).await.unwrap(),
            Some(MessagePart::Tool { state: ToolState::Completed, output: Some(value), .. }) if value == receipt
        ));
        tx.rollback().await.unwrap();
    }
}

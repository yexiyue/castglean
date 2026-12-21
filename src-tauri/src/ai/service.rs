//! Session use cases own transactions. Accepting a run persists its dispatch intent.
use super::{
    types::{decode, encode},
    *,
};
use crate::database::entity::{ai_message, ai_run, ai_session, chapter, project};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DatabaseTransaction,
    EntityTrait, QueryFilter, QueryOrder, Set, TransactionTrait,
};
use std::collections::BTreeMap;

fn identity(id: &str) -> Result<(), AiError> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| AiError::InvalidRequest)
}

pub(crate) async fn create(
    db: &DatabaseConnection,
    request: CreateSession,
) -> Result<SessionInfo, AiError> {
    let tx = db.begin().await?;
    let session = create_in(&tx, request).await?;
    tx.commit().await?;
    Ok(session)
}

pub(super) async fn create_in(
    tx: &DatabaseTransaction,
    request: CreateSession,
) -> Result<SessionInfo, AiError> {
    identity(&request.id)?;
    if request.title.chars().count() > 120 || request.title.contains('\0') {
        return Err(AiError::InvalidRequest);
    }
    // A write before reading avoids a stale WAL read snapshot when another host edits.
    if project::Entity::update_many()
        .col_expr(
            project::Column::Revision,
            Expr::col(project::Column::Revision),
        )
        .filter(project::Column::Id.eq(&request.project_id))
        .exec(tx)
        .await?
        .rows_affected
        != 1
    {
        return Err(AiError::NotFound);
    }
    if let Some(old) = ai_session::Entity::find_by_id(&request.id).one(tx).await? {
        if old.protocol_version != super::PROTOCOL_VERSION {
            return Err(AiError::InvalidRequest);
        }
        if old.project_id != request.project_id
            || old.task_kind != "project_assistant"
            || old.chapter_id.is_some()
            || old.title != request.title
        {
            return Err(AiError::Conflict);
        }
        return super::history::session_info(old);
    }
    let draft = super::focus::read(tx, &request.project_id)
        .await?
        .filter(|f| !f.known && f.id == request.id)
        .and_then(|f| f.configuration);
    let now = run_timestamp();
    let saved = ai_session::ActiveModel {
        id: Set(request.id),
        project_id: Set(request.project_id),
        protocol_version: Set(super::PROTOCOL_VERSION),
        task_kind: Set("project_assistant".into()),
        chapter_id: Set(None),
        title: Set(request.title),
        configuration: Set(encode(&draft)?),
        budget: Set(encode(&Budget::default())?),
        context_compaction_run_id: Set(None),
        next_sequence: Set(0),
        created_at: Set(now.clone()),
        updated_at: Set(now),
    }
    .insert(tx)
    .await?;
    super::focus::store(tx, &saved.project_id, &saved.id, None).await?;
    super::history::session_info(saved)
}

/// Acquire SQLite's writer slot before reading authoritative state. The application
/// transaction, rather than an in-memory mutex, serializes competing send commands.
pub(super) async fn lock_session(
    tx: &impl ConnectionTrait,
    id: &str,
) -> Result<ai_session::Model, AiError> {
    if ai_session::Entity::update_many()
        .col_expr(
            ai_session::Column::NextSequence,
            Expr::col(ai_session::Column::NextSequence),
        )
        .filter(ai_session::Column::Id.eq(id))
        .exec(tx)
        .await?
        .rows_affected
        != 1
    {
        return Err(AiError::NotFound);
    }
    let session = ai_session::Entity::find_by_id(id)
        .one(tx)
        .await?
        .ok_or(AiError::NotFound)?;
    if session.protocol_version != super::PROTOCOL_VERSION
        || session.task_kind != "project_assistant"
    {
        return Err(AiError::InvalidRequest);
    }
    Ok(session)
}

pub(super) async fn replay(
    db: &impl ConnectionTrait,
    request: &StartRun,
) -> Result<Option<RunInfo>, AiError> {
    super::history::require_current(db, &request.session_id).await?;
    let row = ai_run::Entity::find()
        .filter(ai_run::Column::SessionId.eq(&request.session_id))
        .filter(ai_run::Column::RequestId.eq(&request.request_id))
        .one(db)
        .await?;
    row.map(|row| {
        if row.request_hash != request_hash(request)? {
            return Err(AiError::Conflict);
        }
        super::history::run_info(row)
    })
    .transpose()
}

fn request_hash(request: &StartRun) -> Result<String, AiError> {
    Ok(crate::project::hash(
        &serde_json::to_vec(request).map_err(|_| AiError::InvalidRequest)?,
    ))
}

/// Retry is an explicit request for the original run configuration. Toolbar
/// changes only affect new messages; the request itself remains the replay key.
pub(super) async fn run_configuration(
    db: &impl ConnectionTrait,
    request: &StartRun,
) -> Result<Configuration, AiError> {
    let run_id = match &request.trigger {
        Trigger::Retry { run_id } => run_id,
        Trigger::Continue { run_id, .. } if !request.resume.is_empty() => run_id,
        _ => return Ok(request.configuration.clone()),
    };
    let original = ai_run::Entity::find_by_id(run_id)
        .one(db)
        .await?
        .ok_or(AiError::NotFound)?;
    if original.session_id != request.session_id {
        return Err(AiError::Conflict);
    }
    decode(original.configuration)
}

#[cfg(test)]
pub(crate) async fn start(
    db: &DatabaseConnection,
    request: StartRun,
    casting_catalog: Option<crate::voice_binding::CatalogSnapshot>,
) -> Result<RunInfo, AiError> {
    start_desktop(db, request, casting_catalog, None).await
}

struct CastingResources<'a> {
    catalog: Option<crate::voice_binding::CatalogSnapshot>,
    approval: Option<&'a crate::voice_binding::suggest::auditions::ApprovalInventory>,
}

async fn consume_interrupt_answers(
    tx: &impl ConnectionTrait,
    request: &StartRun,
    resources: Option<&crate::voice_binding::suggest::auditions::ApprovalInventory>,
) -> Result<bool, AiError> {
    use crate::voice_binding::suggest::auditions::{APPROVAL_REASON, approval_receipt};

    let mut casting = false;
    for (interrupt, answer) in super::interrupts::match_answers(tx, request).await? {
        let mut response = serde_json::to_value(answer).map_err(|_| AiError::InvalidRequest)?;
        if interrupt.request["reason"] == APPROVAL_REASON {
            casting = true;
            response["castingReceipt"] = approval_receipt(
                resources.ok_or(AiError::InvalidRequest)?,
                tx,
                &interrupt,
                answer,
            )
            .await?;
        }
        super::interrupts::consume(tx, &interrupt.id, &request.request_id, response).await?;
    }
    Ok(casting)
}

pub(super) async fn start_desktop(
    db: &impl TransactionTrait<Transaction = DatabaseTransaction>,
    request: StartRun,
    casting_catalog: Option<crate::voice_binding::CatalogSnapshot>,
    resources: Option<&crate::voice_binding::suggest::auditions::ApprovalInventory>,
) -> Result<RunInfo, AiError> {
    let casting = CastingResources {
        catalog: casting_catalog,
        approval: resources,
    };
    validate_start_request(&request)?;
    let tx = db.begin().await?;
    let session = lock_session(&tx, &request.session_id).await?;
    validate_start_scope(&request)?;
    if let Some(run) = replay(&tx, &request).await? {
        return Ok(run);
    }
    if ai_run::Entity::find()
        .filter(ai_run::Column::SessionId.eq(&session.id))
        .filter(ai_run::Column::Status.is_in(["queued", "running", "cancelling"]))
        .one(&tx)
        .await?
        .is_some()
    {
        return Err(AiError::Busy);
    }
    let casting_continuation = consume_interrupt_answers(&tx, &request, casting.approval).await?;
    let budget: Budget = decode(session.budget.clone())?;
    let configuration = run_configuration(&tx, &request).await?;
    if !session.configuration.is_null() && !matches!(request.trigger, Trigger::Retry { .. }) {
        let previous: Configuration = decode(session.configuration.clone())?;
        if previous != configuration && !request.confirm_rebind {
            return Err(AiError::ConfigurationChanged);
        }
    }
    let scope = load_project_scope(&tx, &session, request.expected_project_revision).await?;
    let project = &scope.project;
    let prior = resolve_prior_run(&tx, &request, &session, &scope, casting_continuation).await?;
    let workspace_context = resolve_workspace_context(
        &tx,
        &request,
        project,
        prior.id.as_deref(),
        casting_continuation,
    )
    .await?;
    let PriorRun {
        id: retry_of,
        original_message,
    } = prior;
    let run_id = request.request_id.clone();
    let message_id = original_message.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let now = run_timestamp();
    let saved = ai_run::ActiveModel {
        id: Set(run_id),
        session_id: Set(session.id.clone()),
        trigger_message_id: Set(message_id.clone()),
        request_id: Set(request.request_id.clone()),
        request_hash: Set(request_hash(&request)?),
        retry_of: Set(retry_of.clone()),
        status: Set("queued".into()),
        configuration: Set(encode(&configuration)?),
        base_revision: Set(project.revision),
        source_hashes: Set(encode(&scope.hashes)?),
        budget: Set(encode(&budget::Ledger::new(budget.clone()))?),
        runtime_started: Set(false),
        workspace_context: Set(Some(encode(&workspace_context)?)),
        tool_intents: Set(None),
        dispatch_after: Set(0),
        dispatched_at: Set(None),
        generation: Set(0),
        owner_instance: Set(None),
        cancel_requested: Set(false),
        error: Set(None),
        created_at: Set(now.clone()),
        finished_at: Set(None),
    }
    .insert(&tx)
    .await?;
    freeze_run_inputs(
        &tx,
        &request,
        &session,
        &workspace_context,
        retry_of.as_deref(),
        &configuration,
        casting,
    )
    .await?;
    let accepted_message = if casting_continuation {
        uuid::Uuid::new_v4().to_string()
    } else {
        message_id
    };
    record_accepted_turn(
        &tx,
        &request,
        &session,
        &configuration,
        accepted_message,
        now,
    )
    .await?;
    tx.commit().await?;
    super::history::run_info(saved)
}
fn validate_start_request(request: &StartRun) -> Result<(), AiError> {
    // AG-UI run identities are opaque strings (the official runtime uses nanoid).
    if request.request_id.is_empty()
        || request.request_id.len() > 256
        || request.request_id.chars().any(char::is_control)
    {
        return Err(AiError::InvalidRequest);
    }
    if request.configuration.revision == 0
        || request.configuration.selection.connection_id.is_empty()
        || request.configuration.selection.model_id.is_empty()
    {
        return Err(AiError::InvalidRequest);
    }
    match &request.trigger {
        Trigger::Message { message } | Trigger::Continue { message, .. }
            if message.trim().is_empty()
                || message.len() > 16 * 1024 * 1024
                || message.contains('\0') =>
        {
            return Err(AiError::InvalidRequest);
        }
        _ => {}
    }
    Ok(())
}

fn validate_start_scope(request: &StartRun) -> Result<(), AiError> {
    if matches!(request.trigger, Trigger::Compact)
        && (!request.resume.is_empty()
            || request.workspace_context.as_ref().is_none_or(|ctx| {
                ctx.action != WorkspaceAction::Compact || ctx.chapter_id.is_some()
            }))
    {
        return Err(AiError::InvalidRequest);
    }
    Ok(())
}

struct ProjectScope {
    project: project::Model,
    hashes: BTreeMap<String, String>,
}

async fn load_project_scope(
    tx: &impl ConnectionTrait,
    session: &ai_session::Model,
    expected_revision: u32,
) -> Result<ProjectScope, AiError> {
    let project = project::Entity::find_by_id(&session.project_id)
        .one(tx)
        .await?
        .ok_or(AiError::NotFound)?;
    if project.revision < 1 || project.revision as u32 != expected_revision {
        return Err(AiError::Conflict);
    }
    let hashes = crate::project::source_hashes(tx, &project.id).await?;
    if hashes.is_empty() {
        return Err(AiError::InvalidRequest);
    }
    Ok(ProjectScope { project, hashes })
}

#[derive(Default)]
struct PriorRun {
    id: Option<String>,
    original_message: Option<String>,
}

async fn resolve_prior_run(
    tx: &impl ConnectionTrait,
    request: &StartRun,
    session: &ai_session::Model,
    scope: &ProjectScope,
    casting_continuation: bool,
) -> Result<PriorRun, AiError> {
    let mut retry_of = None;
    let mut original_message = None;
    if let Trigger::Retry { run_id } | Trigger::Continue { run_id, .. } = &request.trigger {
        let old = ai_run::Entity::find_by_id(run_id)
            .one(tx)
            .await?
            .ok_or(AiError::NotFound)?;
        let valid = match &request.trigger {
            Trigger::Retry { .. } => {
                matches!(old.status.as_str(), "failed" | "interrupted" | "cancelled")
            }
            Trigger::Continue { .. } => {
                matches!(
                    old.status.as_str(),
                    "waiting_for_input" | "interrupted" | "succeeded"
                )
            }
            _ => false,
        };
        if old.session_id != session.id
            || !valid
            || (matches!(request.trigger, Trigger::Retry { .. })
                && (old.base_revision != scope.project.revision
                    || old.source_hashes != encode(&scope.hashes)?))
        {
            return Err(AiError::Conflict);
        }
        if matches!(request.trigger, Trigger::Retry { .. }) || casting_continuation {
            original_message = Some(old.trigger_message_id);
        }
        retry_of = Some(old.id);
    }
    Ok(PriorRun {
        id: retry_of,
        original_message,
    })
}

async fn resolve_workspace_context(
    tx: &impl ConnectionTrait,
    request: &StartRun,
    project: &project::Model,
    retry_of: Option<&str>,
    casting_continuation: bool,
) -> Result<WorkspaceContext, AiError> {
    let mut workspace_context = request.workspace_context.clone();
    let resumed_context = retry_of
        .filter(|_| matches!(request.trigger, Trigger::Retry { .. }) || !request.resume.is_empty());
    if let Some(id) = resumed_context {
        let old = ai_run::Entity::find_by_id(id)
            .one(tx)
            .await?
            .ok_or(AiError::NotFound)?;
        workspace_context = old.workspace_context.map(decode).transpose()?;
    }
    if casting_continuation {
        workspace_context = Some(WorkspaceContext {
            action: WorkspaceAction::Cast,
            chapter_id: None,
            analysis_base_revision: None,
            selection: None,
            audition: workspace_context.and_then(|context| context.audition),
        });
    }
    let mut context = workspace_context.ok_or(AiError::InvalidRequest)?;
    if !matches!(
        context.action,
        WorkspaceAction::Auto | WorkspaceAction::Cast
    ) || context.selection.is_some()
    {
        context.audition = None;
    }
    if let Some(audition) = &context.audition {
        if context.action == WorkspaceAction::Auto
            && context.chapter_id.as_deref() != Some(audition.source.chapter_id.as_str())
        {
            return Err(AiError::InvalidRequest);
        }
        if resumed_context.is_none() {
            audition
                .verify(tx, &project.id)
                .await
                .map_err(|_| AiError::Conflict)?;
        }
    }
    if resumed_context.is_none() {
        context.analysis_base_revision = None;
    }
    if context.action == WorkspaceAction::Compact
        && !matches!(request.trigger, Trigger::Compact | Trigger::Retry { .. })
    {
        return Err(AiError::InvalidRequest);
    }
    if matches!(
        context.action,
        WorkspaceAction::Analyze | WorkspaceAction::Listen
    ) && context.chapter_id.is_none()
    {
        return Err(AiError::InvalidRequest);
    }
    if context.action == WorkspaceAction::Cast && context.chapter_id.is_some() {
        return Err(AiError::InvalidRequest);
    }
    if let Some(selection) = &context.selection {
        if context.action != WorkspaceAction::Auto
            || selection.source.project_id != project.id
            || context.chapter_id.as_deref() != Some(selection.source.chapter_id.as_str())
        {
            return Err(AiError::InvalidRequest);
        }
        crate::chapter_analysis::check_selection_current(tx, selection).await?;
    }
    if let Some(id) = &context.chapter_id {
        let c = chapter::Entity::find_by_id(id)
            .one(tx)
            .await?
            .ok_or(AiError::Conflict)?;
        if c.project_id != project.id {
            return Err(AiError::Conflict);
        }
        if resumed_context.is_none() && context.action == WorkspaceAction::Auto {
            context.analysis_base_revision = Some(
                crate::chapter_analysis::analysis_state(tx, &project.id, id)
                    .await?
                    .map_or(0, |state| state.revision as u32),
            );
        }
    }
    Ok(context)
}

async fn freeze_run_inputs(
    tx: &DatabaseTransaction,
    request: &StartRun,
    session: &ai_session::Model,
    context: &WorkspaceContext,
    retry_of: Option<&str>,
    configuration: &Configuration,
    casting: CastingResources<'_>,
) -> Result<(), AiError> {
    let run_id = &request.request_id;
    let project_id = &session.project_id;
    let resume = if matches!(request.trigger, Trigger::Retry { .. }) || !request.resume.is_empty() {
        retry_of
    } else {
        None
    };
    if context.action == WorkspaceAction::Analyze {
        crate::chapter_analysis::jobs::admit(
            tx,
            project_id,
            context
                .chapter_id
                .as_deref()
                .ok_or(AiError::InvalidRequest)?,
            crate::chapter_analysis::jobs::Origin::Assistant {
                run: run_id,
                call: None,
            },
            configuration.clone(),
            resume,
        )
        .await?;
    }
    if context.action == WorkspaceAction::Cast {
        // The triggering message text rides along as frozen instructions;
        // the resume branch inside freeze ignores it for retried runs.
        let casting_instructions = match &request.trigger {
            Trigger::Message { message } | Trigger::Continue { message, .. } => message.as_str(),
            Trigger::Retry { .. } | Trigger::Compact => "",
        };
        let refreshed_instructions = match (resume, casting.approval) {
            (Some(previous), Some(_)) => {
                crate::voice_binding::suggest::rejected_approval_instructions(tx, run_id, previous)
                    .await?
            }
            _ => None,
        };
        let (catalog, resume, instructions) = match &refreshed_instructions {
            Some(instructions) => (
                casting.approval.map(|inventory| inventory.catalog.clone()),
                None,
                instructions.as_str(),
            ),
            None => (casting.catalog, resume, casting_instructions),
        };
        crate::voice_binding::suggest::freeze(
            tx,
            project_id,
            run_id,
            catalog,
            resume,
            instructions,
            context.audition.as_ref(),
        )
        .await
        .map_err(|_| AiError::InvalidRequest)?;
    }
    Ok(())
}

async fn record_accepted_turn(
    tx: &impl ConnectionTrait,
    request: &StartRun,
    session: &ai_session::Model,
    configuration: &Configuration,
    message_id: String,
    now: String,
) -> Result<(), AiError> {
    if let Trigger::Message { message } | Trigger::Continue { message, .. } = &request.trigger {
        let last = ai_message::Entity::find()
            .filter(ai_message::Column::SessionId.eq(&session.id))
            .order_by_desc(ai_message::Column::Ordinal)
            .one(tx)
            .await?;
        let ordinal = last.map_or(Ok(0), |m| {
            m.ordinal.checked_add(1).ok_or(AiError::StorageFailed)
        })?;
        ai_message::ActiveModel {
            id: Set(message_id),
            session_id: Set(session.id.clone()),
            run_id: Set(Some(request.request_id.clone())),
            ordinal: Set(ordinal),
            role: Set("user".into()),
            version: Set(1),
            parts: Set(
                messages::MessageParts::new(vec![messages::MessagePart::Text {
                    text: message.clone(),
                }])
                .map_err(|_| AiError::InvalidRequest)?,
            ),
            status: Set("complete".into()),
            usage: Set(None),
            created_at: Set(now),
        }
        .insert(tx)
        .await?;
    }
    ai_session::Entity::update_many()
        .col_expr(
            ai_session::Column::Configuration,
            if matches!(request.trigger, Trigger::Retry { .. }) {
                Expr::col(ai_session::Column::Configuration)
            } else {
                Expr::value(encode(configuration)?)
            },
        )
        .col_expr(
            ai_session::Column::NextSequence,
            Expr::value(
                session
                    .next_sequence
                    .checked_add(1)
                    .ok_or(AiError::StorageFailed)?,
            ),
        )
        .col_expr(
            ai_session::Column::UpdatedAt,
            Expr::value(crate::timestamp::unix_seconds()),
        )
        .filter(ai_session::Column::Id.eq(&session.id))
        .exec(tx)
        .await?;
    Ok(())
}

fn run_timestamp() -> String {
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}.{:09}", time.as_secs(), time.subsec_nanos())
}

#[cfg(test)]
#[path = "service_test.rs"]
mod tests;

//! Binding persistence: explicit commands, expected revisions, receipts and audit.
use super::{
    catalog::{CatalogView, VoiceValidity},
    types::*,
};
use crate::{
    database::entity::{character, voice_binding, voice_binding_edit},
    project::receipts::{self, CommandResult},
};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DatabaseTransaction,
    EntityTrait, IntoActiveModel, QueryFilter, Set, TransactionTrait,
};
use serde::{Deserialize, Serialize};

/// One explicit binding command. `origin` states how the decision was made;
/// suggestion adoption reuses the same transaction path with its run reference.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) enum BindingEdit {
    Bind {
        voice: VoiceRef,
        origin: BindingOrigin,
    },
    Unbind {
        origin: BindingOrigin,
    },
}

/// Binding row projection for reads and command snapshots.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BindingView {
    pub binding_id: String,
    pub target: BindingTarget,
    pub revision: u32,
    pub voice: Option<VoiceRef>,
    pub origin: Option<BindingOrigin>,
    pub updated_at: String,
}

fn row_view(row: &voice_binding::Model) -> Result<BindingView, BindingError> {
    let target = BindingTarget::from_columns(&row.target_kind, &row.character_id)
        .ok_or(BindingError::InvalidData)?;
    let stored: StoredBinding =
        serde_json::from_value(row.content.clone()).map_err(|_| BindingError::InvalidData)?;
    if !matches!(stored.format_version, 1 | 2) {
        return Err(BindingError::InvalidData);
    }
    Ok(BindingView {
        binding_id: row.id.clone(),
        target,
        revision: row.revision as u32,
        voice: stored.voice,
        origin: stored.origin,
        updated_at: stored.updated_at,
    })
}

async fn find_row(
    db: &impl ConnectionTrait,
    project_id: &str,
    target: &BindingTarget,
) -> Result<Option<voice_binding::Model>, BindingError> {
    let (kind, character_id) = target.columns();
    voice_binding::Entity::find()
        .filter(voice_binding::Column::ProjectId.eq(project_id))
        .filter(voice_binding::Column::TargetKind.eq(kind))
        .filter(voice_binding::Column::CharacterId.eq(character_id))
        .one(db)
        .await
        .map_err(|_| BindingError::ReadFailed)
}

/// Confirm the target is bindable now: character targets must reference an
/// existing validated identity of this project; narrator always binds.
pub(super) async fn ensure_target(
    tx: &DatabaseTransaction,
    project_id: &str,
    target: &BindingTarget,
) -> Result<(), BindingError> {
    if let Some(character_id) = target.character_id() {
        let row = character::Entity::find_by_id(character_id)
            .one(tx)
            .await
            .map_err(|_| BindingError::ReadFailed)?
            .filter(|row| row.project_id == project_id)
            .ok_or(BindingError::InvalidTarget)?;
        if !matches!(row.status.as_str(), "confirmed" | "candidate") {
            return Err(BindingError::InvalidTarget);
        }
    }
    Ok(())
}

pub(crate) async fn bindings(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<Vec<BindingView>, BindingError> {
    let rows = voice_binding::Entity::find()
        .filter(voice_binding::Column::ProjectId.eq(project_id))
        .all(db)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let mut views: Vec<BindingView> = rows.iter().map(row_view).collect::<Result<_, _>>()?;
    views.sort_by_key(|view| view.target.storage_key());
    Ok(views)
}

/// A project target currently bound to a given voice, across all projects.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoiceReference {
    pub project_id: String,
    pub target: BindingTarget,
}

/// Reverse lookup across every project: which targets reference this voice.
/// Used for reverse references in the voice detail page and delete protection.
pub(crate) async fn references(
    db: &impl ConnectionTrait,
    voice: &VoiceRef,
) -> Result<Vec<VoiceReference>, BindingError> {
    let rows = voice_binding::Entity::find()
        .all(db)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let voice_key = voice.key();
    let mut found = Vec::new();
    for row in rows {
        let stored: StoredBinding =
            serde_json::from_value(row.content.clone()).map_err(|_| BindingError::InvalidData)?;
        if stored
            .voice
            .as_ref()
            .is_some_and(|voice| voice.key() == voice_key)
            && let Some(target) = BindingTarget::from_columns(&row.target_kind, &row.character_id)
        {
            found.push(VoiceReference {
                project_id: row.project_id,
                target,
            });
        }
    }
    found.sort_by(|a, b| {
        (&a.project_id, a.target.storage_key()).cmp(&(&b.project_id, b.target.storage_key()))
    });
    Ok(found)
}

/// Apply one binding command atomically: replay-safe, guarded by the expected
/// project revision and the binding row's own revision, with an audit trail.
pub(super) fn binding_fingerprint(
    project_id: &str,
    target: &BindingTarget,
    expected_project_revision: u32,
    expected_binding_revision: u32,
    edit: &BindingEdit,
) -> Result<String, BindingError> {
    receipts::fingerprint(
        "voice_binding",
        &(
            project_id,
            target.storage_key(),
            expected_project_revision,
            expected_binding_revision,
            edit,
        ),
    )
    .map_err(|_| BindingError::InvalidData)
}

pub(super) async fn replay_binding(
    db: &DatabaseConnection,
    project_id: &str,
    target: &BindingTarget,
    command_id: &str,
    expected_project_revision: u32,
    expected_binding_revision: u32,
    edit: &BindingEdit,
) -> Result<Option<CommandResult>, BindingError> {
    let fingerprint = binding_fingerprint(
        project_id,
        target,
        expected_project_revision,
        expected_binding_revision,
        edit,
    )?;
    receipts::replay(db, command_id, "voice_binding", &fingerprint)
        .await
        .map_err(|_| BindingError::Conflict)
}

#[expect(
    clippy::too_many_arguments,
    reason = "Revision-guarded binding command and authoritative catalog"
)]
pub(crate) async fn apply(
    db: &DatabaseConnection,
    project_id: &str,
    target: &BindingTarget,
    command_id: &str,
    expected_project_revision: u32,
    expected_binding_revision: u32,
    catalog: &CatalogView,
    edit: BindingEdit,
) -> Result<CommandResult, BindingError> {
    validate_binding_target(target)?;
    if let BindingEdit::Bind { voice, .. } = &edit {
        validate_voice_ref(voice)?;
    }
    let fingerprint = binding_fingerprint(
        project_id,
        target,
        expected_project_revision,
        expected_binding_revision,
        &edit,
    )?;
    if let Some(result) = receipts::replay(db, command_id, "voice_binding", &fingerprint)
        .await
        .map_err(|_| BindingError::Conflict)?
    {
        return Ok(result);
    }
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    let project_revision = crate::project::store::lock(&tx, project_id)
        .await
        .map_err(|_| BindingError::NotFound)?;
    if project_revision != expected_project_revision {
        return Err(BindingError::Conflict);
    }
    let result = apply_locked(
        &tx,
        project_id,
        target,
        command_id,
        expected_binding_revision,
        catalog,
        edit,
        &fingerprint,
    )
    .await?;
    tx.commit().await.map_err(|_| BindingError::WriteFailed)?;
    Ok(result)
}

/// The caller holds the project write lock throughout this edit or batch.
#[expect(
    clippy::too_many_arguments,
    reason = "The command shares a locked transaction with its audit and receipt"
)]
pub(super) async fn apply_locked(
    tx: &DatabaseTransaction,
    project_id: &str,
    target: &BindingTarget,
    command_id: &str,
    expected_binding_revision: u32,
    catalog: &CatalogView,
    edit: BindingEdit,
    fingerprint: &str,
) -> Result<CommandResult, BindingError> {
    if let Some(result) = receipts::replay(tx, command_id, "voice_binding", fingerprint)
        .await
        .map_err(|_| BindingError::Conflict)?
    {
        return Ok(result);
    }
    if let BindingEdit::Bind { voice, .. } = &edit
        && catalog.evaluate(voice) != VoiceValidity::Valid
    {
        return Err(BindingError::InvalidVoiceRef);
    }
    ensure_target(tx, project_id, target).await?;
    let row = find_row(tx, project_id, target).await?;
    let (before, binding_id, revision) = match &row {
        None => {
            let BindingEdit::Bind { .. } = &edit else {
                return Err(BindingError::Conflict);
            };
            if expected_binding_revision != 0 {
                return Err(BindingError::Conflict);
            }
            (None, uuid::Uuid::new_v4().to_string(), 1)
        }
        Some(existing) => {
            if existing.revision as u32 != expected_binding_revision {
                return Err(BindingError::Conflict);
            }
            let before = row_view(existing)?;
            if matches!(edit, BindingEdit::Unbind { .. }) && before.voice.is_none() {
                return Err(BindingError::Conflict);
            }
            (
                before.voice,
                existing.id.clone(),
                existing
                    .revision
                    .checked_add(1)
                    .ok_or(BindingError::InvalidData)? as u32,
            )
        }
    };
    let operation = match (&before, &edit) {
        (None, BindingEdit::Bind { .. }) => "bind",
        (Some(_), BindingEdit::Bind { .. }) => "rebind",
        (Some(_), BindingEdit::Unbind { .. }) => "unbind",
        (None, BindingEdit::Unbind { .. }) => return Err(BindingError::Conflict),
    };
    let (voice, origin) = match edit {
        BindingEdit::Bind { voice, origin } => (Some(voice), origin),
        BindingEdit::Unbind { origin } => (None, origin),
    };
    let stored = StoredBinding {
        format_version: 2,
        voice,
        origin: Some(origin),
        updated_at: crate::timestamp::unix_seconds(),
    };
    let content = serde_json::to_value(&stored).map_err(|_| BindingError::InvalidData)?;
    match row {
        Some(existing) => {
            let mut update = existing.into_active_model();
            update.revision = Set(revision as i32);
            update.content = Set(content);
            update
                .update(tx)
                .await
                .map_err(|_| BindingError::WriteFailed)?;
        }
        None => {
            let (kind, character_id) = target.columns();
            voice_binding::ActiveModel {
                id: Set(binding_id.clone()),
                project_id: Set(project_id.to_owned()),
                target_kind: Set(kind.to_owned()),
                character_id: Set(character_id.to_owned()),
                revision: Set(revision as i32),
                content: Set(content),
            }
            .insert(tx)
            .await
            .map_err(|_| BindingError::WriteFailed)?;
        }
    }
    let before_value = before
        .as_ref()
        .map(serde_json::to_value)
        .transpose()
        .map_err(|_| BindingError::InvalidData)?;
    let after_value = stored
        .voice
        .as_ref()
        .map(serde_json::to_value)
        .transpose()
        .map_err(|_| BindingError::InvalidData)?;
    voice_binding_edit::ActiveModel {
        id: Set(command_id.to_owned()),
        project_id: Set(project_id.to_owned()),
        binding_id: Set(binding_id.clone()),
        operation: Set(operation.to_owned()),
        revision: Set(revision as i32),
        before: Set(before_value),
        after: Set(after_value),
    }
    .insert(tx)
    .await
    .map_err(|_| BindingError::WriteFailed)?;
    let result = CommandResult {
        version: 1,
        project_id: project_id.to_owned(),
        revision,
        result_id: Some(binding_id),
    };
    receipts::record(tx, command_id, "voice_binding", fingerprint, &result)
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    Ok(result)
}

#[cfg(test)]
#[path = "store_test.rs"]
mod tests;

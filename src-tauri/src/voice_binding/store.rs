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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        clone_route: Option<Box<CloneRoute>>,
        voice: VoiceRef,
        origin: BindingOrigin,
    },
    Unbind {
        origin: BindingOrigin,
    },
}

/// `voice_bindings.content`. `voice: None` marks an unbound target whose row and
/// history are kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredBinding {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    clone_route: Option<CloneRoute>,
    format_version: u32,
    voice: Option<VoiceRef>,
    origin: Option<BindingOrigin>,
    updated_at: String,
}

impl StoredBinding {
    const VERSION: u32 = 4;

    fn validate(&self) -> Result<(), BindingError> {
        if !(1..=Self::VERSION).contains(&self.format_version) {
            return Err(BindingError::InvalidData);
        }
        if let Some(voice) = &self.voice {
            validate_voice_ref(voice).map_err(|_| BindingError::InvalidData)?;
        }
        if self.format_version == 4 && self.clone_route.is_none() {
            return Err(BindingError::InvalidData);
        }
        if let Some(route) = &self.clone_route {
            if self.format_version != if route.versions.is_some() { 4 } else { 3 } {
                return Err(BindingError::InvalidData);
            }
            route.validate(self.voice.as_ref())?;
        }
        Ok(())
    }
}

/// Binding row projection for reads and command snapshots.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BindingView {
    pub clone_route: Option<CloneRoute>,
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
    stored.validate()?;
    Ok(BindingView {
        clone_route: stored.clone_route,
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

/// A single-voice chapter may reuse a binding, but cannot create one by ranking
/// unbound references. Keep the original choice even when it needs repair.
pub(crate) async fn narrator_binding(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<Option<BindingView>, BindingError> {
    find_row(db, project_id, &BindingTarget::Narrator)
        .await?
        .as_ref()
        .map(row_view)
        .transpose()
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
    let mut found = Vec::new();
    for row in rows {
        let binding = row_view(&row)?;
        if binding.voice.as_ref() == Some(voice) {
            found.push(VoiceReference {
                project_id: row.project_id,
                target: binding.target,
            });
        }
    }
    found.sort_by(|a, b| {
        (&a.project_id, a.target.storage_key()).cmp(&(&b.project_id, b.target.storage_key()))
    });
    Ok(found)
}

/// One user intent. Replay depends only on the submitted arguments, never
/// on a mutable recording or on whatever model is now preferred.
pub(super) struct BindingWrite<'a> {
    pub project_id: &'a str,
    pub target: &'a BindingTarget,
    command_id: &'a str,
    expected_project_revision: u32,
    expected_binding_revision: u32,
    fingerprint: String,
}

impl<'a> BindingWrite<'a> {
    pub(super) fn new(
        project_id: &'a str,
        target: &'a BindingTarget,
        command_id: &'a str,
        expected_project_revision: u32,
        expected_binding_revision: u32,
        request: &impl Serialize,
    ) -> Result<Self, BindingError> {
        validate_binding_target(target)?;
        let fingerprint = receipts::fingerprint(
            "voice_binding",
            &(
                project_id,
                target.storage_key(),
                expected_project_revision,
                expected_binding_revision,
                request,
            ),
        )
        .map_err(|_| BindingError::InvalidData)?;
        Ok(Self {
            project_id,
            target,
            command_id,
            expected_project_revision,
            expected_binding_revision,
            fingerprint,
        })
    }

    pub(super) async fn replay(
        &self,
        db: &impl ConnectionTrait,
    ) -> Result<Option<CommandResult>, BindingError> {
        receipts::replay(db, self.command_id, "voice_binding", &self.fingerprint)
            .await
            .map_err(|_| BindingError::Conflict)
    }

    pub(super) async fn begin(
        &self,
        db: &DatabaseConnection,
    ) -> Result<DatabaseTransaction, BindingError> {
        let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
        let revision = crate::project::store::lock(&tx, self.project_id)
            .await
            .map_err(|_| BindingError::NotFound)?;
        if revision != self.expected_project_revision {
            return Err(BindingError::Conflict);
        }
        Ok(tx)
    }

    pub(super) async fn apply(
        &self,
        db: &DatabaseConnection,
        catalog: &CatalogView,
        edit: BindingEdit,
    ) -> Result<CommandResult, BindingError> {
        let tx = self.begin(db).await?;
        let result = self.apply_locked(&tx, catalog, edit).await?;
        tx.commit().await.map_err(|_| BindingError::WriteFailed)?;
        Ok(result)
    }

    /// The caller holds the project write lock throughout this edit or batch.
    pub(super) async fn apply_locked(
        &self,
        tx: &DatabaseTransaction,
        catalog: &CatalogView,
        edit: BindingEdit,
    ) -> Result<CommandResult, BindingError> {
        if let Some(result) = self.replay(tx).await? {
            return Ok(result);
        }
        let Self {
            project_id,
            target,
            command_id,
            expected_binding_revision,
            ..
        } = *self;
        if let BindingEdit::Bind { voice, .. } = &edit {
            validate_voice_ref(voice)?;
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
        let (voice, origin, clone_route) = match edit {
            BindingEdit::Bind {
                voice,
                origin,
                clone_route,
            } => (Some(voice), origin, clone_route.map(|route| *route)),
            BindingEdit::Unbind { origin } => (None, origin, None),
        };
        let stored = StoredBinding {
            format_version: if clone_route.as_ref().is_some_and(|r| r.versions.is_some()) {
                4
            } else {
                3
            },
            clone_route,
            voice,
            origin: Some(origin),
            updated_at: crate::timestamp::unix_seconds(),
        };
        stored.validate()?;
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
        receipts::record(tx, command_id, "voice_binding", &self.fingerprint, &result)
            .await
            .map_err(|_| BindingError::WriteFailed)?;
        Ok(result)
    }
}

#[cfg(test)]
#[expect(
    clippy::too_many_arguments,
    reason = "Exercise guarded edits with explicit revisions"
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
    let write = BindingWrite::new(
        project_id,
        target,
        command_id,
        expected_project_revision,
        expected_binding_revision,
        &edit,
    )?;
    if let Some(result) = write.replay(db).await? {
        return Ok(result);
    }
    write.apply(db, catalog, edit).await
}

#[cfg(test)]
#[path = "store_test.rs"]
mod tests;

//! Voice profiles: a per-target advice layer, persisted and human-editable.
//! Suggestions never write here directly; only explicit commands do.
use super::types::*;
use crate::{
    database::entity::character_voice_profile,
    project::receipts::{self, CommandResult},
};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DatabaseTransaction,
    EntityTrait, IntoActiveModel, QueryFilter, Set, TransactionTrait,
};
use serde::Serialize;
use std::collections::BTreeMap;

/// Profile row projection for reads and command snapshots.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileView {
    pub target: BindingTarget,
    pub revision: u32,
    pub text: String,
    pub provenance: Option<ProfileProvenance>,
    pub gender: GenderSlots,
    pub effective_gender: Option<EffectiveGender>,
    pub updated_at: String,
}

fn row_view(row: &character_voice_profile::Model) -> Result<ProfileView, BindingError> {
    let target = BindingTarget::from_columns(&row.target_kind, &row.character_id)
        .ok_or(BindingError::InvalidData)?;
    let stored = decode(row)?;
    Ok(ProfileView {
        target,
        revision: row.revision as u32,
        text: stored.text,
        provenance: stored.provenance,
        effective_gender: stored.gender.effective(),
        gender: stored.gender,
        updated_at: stored.updated_at,
    })
}

fn decode(row: &character_voice_profile::Model) -> Result<StoredProfile, BindingError> {
    let stored: StoredProfile =
        serde_json::from_value(row.content.clone()).map_err(|_| BindingError::InvalidData)?;
    if !matches!(stored.format_version, 1 | 2) {
        return Err(BindingError::InvalidData);
    }
    Ok(stored)
}

pub(crate) async fn character_genders(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<BTreeMap<String, EffectiveGender>, BindingError> {
    Ok(profiles(db, project_id)
        .await?
        .into_iter()
        .filter_map(|profile| match (profile.target, profile.effective_gender) {
            (BindingTarget::Character { character_id }, Some(gender)) => {
                Some((character_id, gender))
            }
            _ => None,
        })
        .collect())
}

pub(crate) async fn save_analyzed_genders(
    tx: &DatabaseTransaction,
    project_id: &str,
    version_id: &str,
    genders: &BTreeMap<String, VoiceGender>,
) -> Result<(), BindingError> {
    for (character_id, value) in genders {
        let target = BindingTarget::Character {
            character_id: character_id.clone(),
        };
        match super::store::ensure_target(tx, project_id, &target).await {
            Err(BindingError::InvalidTarget) => continue,
            result => result?,
        }
        let existing = find_row(tx, project_id, &target).await?;
        let mut stored = current(existing.as_ref())?;
        // Only the analysis slot fills here. A person's choice stays theirs, and
        // the analysis value it overrides remains visible next to it.
        if stored.gender.analysis.is_some() {
            continue;
        }
        stored.gender.analysis = Some(AnalyzedGender {
            value: *value,
            version_id: version_id.to_owned(),
        });
        save_row(tx, project_id, &target, existing, stored).await?;
    }
    Ok(())
}

async fn find_row(
    db: &impl ConnectionTrait,
    project_id: &str,
    target: &BindingTarget,
) -> Result<Option<character_voice_profile::Model>, BindingError> {
    let (kind, character_id) = target.columns();
    character_voice_profile::Entity::find()
        .filter(character_voice_profile::Column::ProjectId.eq(project_id))
        .filter(character_voice_profile::Column::TargetKind.eq(kind))
        .filter(character_voice_profile::Column::CharacterId.eq(character_id))
        .one(db)
        .await
        .map_err(|_| BindingError::ReadFailed)
}

pub(crate) async fn profiles(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<Vec<ProfileView>, BindingError> {
    let rows = character_voice_profile::Entity::find()
        .filter(character_voice_profile::Column::ProjectId.eq(project_id))
        .all(db)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let mut views: Vec<ProfileView> = rows.iter().map(row_view).collect::<Result<Vec<_>, _>>()?;
    views.sort_by_key(|view| view.target.storage_key());
    Ok(views)
}

/// Set a profile through an explicit command. `provenance` distinguishes human
/// edits from adopted suggestions; suggestion runs themselves never call this
/// without an explicit user command carrying the expected revisions.
#[expect(
    clippy::too_many_arguments,
    reason = "Explicit adoption contract with expected revisions"
)]
pub(crate) async fn set(
    db: &DatabaseConnection,
    project_id: &str,
    target: &BindingTarget,
    command_id: &str,
    expected_project_revision: u32,
    expected_profile_revision: u32,
    text: &str,
    provenance: ProfileProvenance,
) -> Result<CommandResult, BindingError> {
    validate_profile_text(text)?;
    edit(
        db,
        project_id,
        target,
        command_id,
        expected_project_revision,
        expected_profile_revision,
        ProfileEdit::Text { text, provenance },
    )
    .await
}

pub(super) async fn set_gender(
    db: &DatabaseConnection,
    project_id: &str,
    target: &BindingTarget,
    command_id: &str,
    expected_project_revision: u32,
    expected_profile_revision: u32,
    gender: Option<VoiceGender>,
) -> Result<CommandResult, BindingError> {
    if target.character_id().is_none() {
        return Err(BindingError::InvalidTarget);
    }
    edit(
        db,
        project_id,
        target,
        command_id,
        expected_project_revision,
        expected_profile_revision,
        ProfileEdit::Gender(gender),
    )
    .await
}

enum ProfileEdit<'a> {
    Text {
        text: &'a str,
        provenance: ProfileProvenance,
    },
    Gender(Option<VoiceGender>),
}

async fn edit(
    db: &DatabaseConnection,
    project_id: &str,
    target: &BindingTarget,
    command_id: &str,
    expected_project_revision: u32,
    expected_profile_revision: u32,
    edit: ProfileEdit<'_>,
) -> Result<CommandResult, BindingError> {
    validate_binding_target(target)?;
    let operation = match edit {
        ProfileEdit::Text { .. } => "voice_binding_profile",
        ProfileEdit::Gender(_) => "voice_binding_gender",
    };
    // The text fingerprint keeps its original flat shape so that receipts
    // recorded before the gender command existed still match.
    let fingerprint = match &edit {
        ProfileEdit::Text { text, provenance } => receipts::fingerprint(
            operation,
            &(
                project_id,
                target.storage_key(),
                expected_project_revision,
                expected_profile_revision,
                text,
                provenance,
            ),
        ),
        ProfileEdit::Gender(gender) => receipts::fingerprint(
            operation,
            &(
                project_id,
                target.storage_key(),
                expected_project_revision,
                expected_profile_revision,
                gender,
            ),
        ),
    }
    .map_err(|_| BindingError::InvalidData)?;
    if let Some(result) = receipts::replay(db, command_id, operation, &fingerprint)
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
    if let Some(result) = receipts::replay(&tx, command_id, operation, &fingerprint)
        .await
        .map_err(|_| BindingError::Conflict)?
    {
        return Ok(result);
    }
    super::store::ensure_target(&tx, project_id, target).await?;
    let existing = find_row(&tx, project_id, target).await?;
    if existing.as_ref().map_or(0, |row| row.revision as u32) != expected_profile_revision {
        return Err(BindingError::Conflict);
    }
    let mut stored = current(existing.as_ref())?;
    match edit {
        ProfileEdit::Text { text, provenance } => {
            stored.text = text.trim().to_owned();
            stored.provenance = Some(provenance);
        }
        ProfileEdit::Gender(gender) => stored.gender.human = gender,
    }
    let (profile_id, revision) = save_row(&tx, project_id, target, existing, stored).await?;
    let result = CommandResult {
        version: 1,
        project_id: project_id.to_owned(),
        revision,
        result_id: Some(profile_id),
    };
    receipts::record(&tx, command_id, operation, &fingerprint, &result)
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    tx.commit().await.map_err(|_| BindingError::WriteFailed)?;
    Ok(result)
}

fn current(row: Option<&character_voice_profile::Model>) -> Result<StoredProfile, BindingError> {
    row.map(decode).unwrap_or_else(|| {
        Ok(StoredProfile {
            format_version: 2,
            text: String::new(),
            provenance: None,
            gender: GenderSlots::default(),
            updated_at: String::new(),
        })
    })
}

async fn save_row(
    tx: &DatabaseTransaction,
    project_id: &str,
    target: &BindingTarget,
    existing: Option<character_voice_profile::Model>,
    mut stored: StoredProfile,
) -> Result<(String, u32), BindingError> {
    let (profile_id, revision) = match &existing {
        Some(row) => (
            row.id.clone(),
            row.revision
                .checked_add(1)
                .ok_or(BindingError::InvalidData)? as u32,
        ),
        None => (uuid::Uuid::new_v4().to_string(), 1),
    };
    stored.format_version = 2;
    stored.updated_at = crate::timestamp::unix_seconds();
    let content = serde_json::to_value(stored).map_err(|_| BindingError::InvalidData)?;
    match existing {
        Some(row) => {
            let mut update = row.into_active_model();
            update.revision = Set(revision as i32);
            update.content = Set(content);
            update
                .update(tx)
                .await
                .map_err(|_| BindingError::WriteFailed)?;
        }
        None => {
            let (kind, character_id) = target.columns();
            character_voice_profile::ActiveModel {
                id: Set(profile_id.clone()),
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
    Ok((profile_id, revision))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn analyzed_gender_fills_once_and_manual_edits_can_be_cleared() {
        use crate::database::entity::character;
        let (_root, db) = fixture().await;
        character::ActiveModel {
            id: Set("hero".into()),
            project_id: Set("project".into()),
            display_name: Set("主角".into()),
            revision: Set(1),
            status: Set("candidate".into()),
            content: Set(serde_json::json!({})),
        }
        .insert(&db)
        .await
        .unwrap();
        let tx = db.begin().await.unwrap();
        save_analyzed_genders(
            &tx,
            "project",
            "v1",
            &BTreeMap::from([
                ("hero".into(), VoiceGender::Female),
                ("missing".into(), VoiceGender::Female),
            ]),
        )
        .await
        .unwrap();
        save_analyzed_genders(
            &tx,
            "project",
            "v2",
            &BTreeMap::from([("hero".into(), VoiceGender::Male)]),
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
        let target = BindingTarget::Character {
            character_id: "hero".into(),
        };
        let command_id = uuid::Uuid::new_v4().to_string();
        let set_male = || {
            set_gender(
                &db,
                "project",
                &target,
                &command_id,
                1,
                1,
                Some(VoiceGender::Male),
            )
        };
        let saved = set_male().await.unwrap();
        assert_eq!(set_male().await.unwrap().revision, saved.revision);
        assert_eq!(
            set_gender(
                &db,
                "project",
                &target,
                &uuid::Uuid::new_v4().to_string(),
                1,
                1,
                None
            )
            .await
            .unwrap_err(),
            BindingError::Conflict
        );
        set(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            saved.revision,
            "画像",
            ProfileProvenance::Human,
        )
        .await
        .unwrap();
        let view = profiles(&db, "project").await.unwrap().pop().unwrap();
        assert_eq!(view.gender.analysis.unwrap().version_id, "v1");
        assert_eq!(view.effective_gender.unwrap().value, VoiceGender::Male);
        set_gender(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            view.revision,
            None,
        )
        .await
        .unwrap();
        let view = profiles(&db, "project").await.unwrap().pop().unwrap();
        assert_eq!(view.text, "画像");
        assert_eq!(view.effective_gender.unwrap().value, VoiceGender::Female);
    }

    #[tokio::test]
    async fn analysis_recorded_after_a_manual_choice_keeps_both_values() {
        use crate::database::entity::character;
        let (_root, db) = fixture().await;
        character::ActiveModel {
            id: Set("hero".into()),
            project_id: Set("project".into()),
            display_name: Set("主角".into()),
            revision: Set(1),
            status: Set("candidate".into()),
            content: Set(serde_json::json!({})),
        }
        .insert(&db)
        .await
        .unwrap();
        let target = BindingTarget::Character {
            character_id: "hero".into(),
        };
        set_gender(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            0,
            Some(VoiceGender::Male),
        )
        .await
        .unwrap();
        let tx = db.begin().await.unwrap();
        save_analyzed_genders(
            &tx,
            "project",
            "v1",
            &BTreeMap::from([("hero".into(), VoiceGender::Female)]),
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
        let view = profiles(&db, "project").await.unwrap().pop().unwrap();
        assert_eq!(view.gender.human, Some(VoiceGender::Male));
        assert_eq!(view.gender.analysis.unwrap().value, VoiceGender::Female);
        assert_eq!(view.effective_gender.unwrap().value, VoiceGender::Male);
    }

    #[test]
    fn v1_profile_without_gender_decodes_as_unknown() {
        let row = character_voice_profile::Model {
            id: "profile".into(),
            project_id: "project".into(),
            target_kind: "character".into(),
            character_id: "hero".into(),
            revision: 1,
            content: serde_json::json!({"formatVersion":1,"text":"画像","provenance":null,"updatedAt":"1"}),
        };
        let view = row_view(&row).unwrap();
        assert_eq!(view.effective_gender, None);
        assert_eq!(view.gender, GenderSlots::default());
    }

    async fn fixture() -> (tempfile::TempDir, DatabaseConnection) {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None)
            .await
            .unwrap();
        (root, db)
    }

    #[tokio::test]
    async fn profiles_reject_missing_and_foreign_characters() {
        let (_root, db) = fixture().await;
        for (id, owner, status) in [
            ("candidate", "project", "candidate"),
            ("foreign", "other", "confirmed"),
        ] {
            if owner == "other" {
                let mut project = crate::database::entity::project::Entity::find_by_id("project")
                    .one(&db)
                    .await
                    .unwrap()
                    .unwrap()
                    .into_active_model();
                project.id = Set("other".into());
                project.insert(&db).await.unwrap();
            }
            crate::database::entity::character::ActiveModel {
                id: Set(id.into()),
                project_id: Set(owner.into()),
                display_name: Set(id.into()),
                status: Set(status.into()),
                revision: Set(1),
                content: Set(serde_json::json!({})),
            }
            .insert(&db)
            .await
            .unwrap();
        }
        for id in ["missing", "foreign"] {
            let result = set(
                &db,
                "project",
                &BindingTarget::Character {
                    character_id: id.into(),
                },
                &uuid::Uuid::new_v4().to_string(),
                1,
                0,
                "画像",
                ProfileProvenance::Human,
            )
            .await;
            assert_eq!(result.unwrap_err(), BindingError::InvalidTarget);
        }
        assert!(profiles(&db, "project").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn human_edit_is_persisted_replay_safe_and_revision_guarded() {
        let (_root, db) = fixture().await;
        let target = BindingTarget::Narrator;
        let command_id = uuid::Uuid::new_v4().to_string();
        let first = set(
            &db,
            "project",
            &target,
            &command_id,
            1,
            0,
            "  沉稳的中年男声，语速偏慢  ",
            ProfileProvenance::Human,
        )
        .await
        .unwrap();
        assert_eq!(first.revision, 1);
        let view = profiles(&db, "project")
            .await
            .unwrap()
            .into_iter()
            .find(|view| view.target == target)
            .unwrap();
        assert_eq!(view.text, "沉稳的中年男声，语速偏慢");
        assert_eq!(view.provenance, Some(ProfileProvenance::Human));
        // Replay must carry the identical request, including untrimmed text.
        let replayed = set(
            &db,
            "project",
            &target,
            &command_id,
            1,
            0,
            "  沉稳的中年男声，语速偏慢  ",
            ProfileProvenance::Human,
        )
        .await
        .unwrap();
        assert_eq!(first, replayed);
        // Stale expected revision is rejected.
        assert_eq!(
            set(
                &db,
                "project",
                &target,
                &uuid::Uuid::new_v4().to_string(),
                1,
                0,
                "新的描述",
                ProfileProvenance::Human
            )
            .await
            .unwrap_err(),
            BindingError::Conflict
        );
        // Adopting a suggestion is an explicit command with its own provenance;
        // it advances the revision like any other explicit edit.
        let adopted = set(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            1,
            "建议的青年男声",
            ProfileProvenance::Suggestion {
                run_id: "run-1".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(adopted.revision, 2);
        let view = profiles(&db, "project")
            .await
            .unwrap()
            .into_iter()
            .find(|view| view.target == target)
            .unwrap();
        assert_eq!(
            view.provenance,
            Some(ProfileProvenance::Suggestion {
                run_id: "run-1".into()
            })
        );
    }

    #[tokio::test]
    async fn profiles_allow_clearing_and_bound_text_limits() {
        let (_root, db) = fixture().await;
        let target = BindingTarget::Narrator;
        set(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            0,
            "有描述",
            ProfileProvenance::Human,
        )
        .await
        .unwrap();
        let cleared = set(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            1,
            "",
            ProfileProvenance::Human,
        )
        .await
        .unwrap();
        assert_eq!(cleared.revision, 2);
        let view = profiles(&db, "project")
            .await
            .unwrap()
            .into_iter()
            .find(|view| view.target == target)
            .unwrap();
        assert_eq!(view.text, "");
        assert!(
            set(
                &db,
                "project",
                &target,
                &uuid::Uuid::new_v4().to_string(),
                1,
                2,
                &"长".repeat(PROFILE_TEXT_MAX + 1),
                ProfileProvenance::Human
            )
            .await
            .is_err()
        );
        // Empty profiles never touch bindings or characters.
        assert!(
            super::super::store::bindings(&db, "project")
                .await
                .unwrap()
                .is_empty()
        );
    }
}

//! Exercise the frozen AI candidate list offline, without a provider or adoption.
use super::*;
use crate::voice_binding::LibraryRole;
use sea_orm::TransactionTrait;

/// The caller supplies the four voices allowed for this isolated experiment.
pub(crate) async fn cast_trial(
    db: &DatabaseConnection,
    source: &crate::chapter_analysis::SourceBinding,
    scope: &crate::voice_binding::CastingScope,
    roles: Vec<(String, LibraryRole)>,
) -> anyhow::Result<()> {
    use crate::voice_binding::{casting_needed, commit_cast, pool::CastingPool};
    let mut catalog = CatalogSnapshot {
        presets: vec![],
        library: roles
            .iter()
            .map(|(name, role)| CatalogVoice {
                recording_hint: None,
                fingerprint: Some(role.route.fingerprint.clone()),
                id: role.id.clone(),
                name: name.clone(),
                description: role.description.clone(),
                narrator: None,
                gender: None,
            })
            .collect(),
    };
    catalog.describe_library(
        roles
            .iter()
            .map(|(_, role)| (role.id.as_str(), role.gender, role.narrator)),
    );
    let tx = db.begin().await?;
    freeze(
        &tx,
        &source.project_id,
        "trial",
        Some(catalog),
        None,
        "",
        None,
    )
    .await?;
    let saved = casting_input::Entity::find_by_id("trial")
        .one(&tx)
        .await?
        .unwrap();
    let input: StoredCastingInput = serde_json::from_value(saved.content)?;
    let payload = draft::Draft::new(input).payload();
    tx.rollback().await?;
    assert_eq!(payload["shortlists"].as_object().unwrap().len(), 4);
    for target in &scope.targets {
        let first = payload["shortlists"][target.storage_key()]["library"][0]
            .as_u64()
            .unwrap();
        let expected = target.character_id().unwrap_or("N1").to_lowercase();
        assert_eq!(
            payload["catalog"]["library"][first as usize]["id"],
            expected
        );
    }

    let mut pool = CastingPool::from_voices(&[]);
    for (_, role) in roles {
        pool.add_role(role);
    }
    assert!(casting_needed(db, &source.project_id, scope, &pool, None).await?);
    commit_cast(db, source, "listen", scope, &pool, None).await?;
    assert!(!casting_needed(db, &source.project_id, scope, &pool, None).await?);
    let bindings = store::bindings(db, &source.project_id).await?;
    assert_eq!(bindings.len(), 4);
    for row in bindings {
        let id = row.target.character_id().unwrap_or("N1").to_lowercase();
        let voice = VoiceRef::Library { id };
        assert_eq!(row.voice, Some(voice.clone()));
        assert!(matches!(row.origin, Some(BindingOrigin::Automatic { .. })));
        assert!(row.clone_route.is_some());
        assert_eq!(row.clone_route.as_ref(), pool.route(&voice));
    }
    println!("frozen shortlist and committed automatic route match for all four targets");
    Ok(())
}

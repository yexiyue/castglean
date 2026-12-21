//! Chapter attribution phase checkpoints; publication remains the existing whole-chapter transaction.
use super::{
    agent_core::{CoreCharacter, CoreRange, Draft, ValidatedAnalysis},
    agent_runtime::{self, EmotionStrategy, Models, Persistence},
    checkpoint::{Outcome, ReviewProgress, WindowRecord, WindowReview},
    execution::failure,
    input, query, store,
    types::*,
    windows,
};
use crate::{
    ai::{RunFailure, dispatch::ToolDispatch, output::Output},
    database::entity::analysis_window,
};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, Set,
    TransactionTrait,
};
use serde_json::json;
use std::{collections::BTreeMap, path::Path};
use tokio_util::sync::CancellationToken;

fn roles(
    input: &input::Input,
    local: &BTreeMap<String, Character>,
    voice_facts: &crate::voice_binding::age::Facts,
) -> Vec<CoreCharacter> {
    input
        .characters
        .iter()
        .chain(local.values())
        .map(|c| {
            let mut extra = BTreeMap::from([
                ("origin".into(), json!(c.origin)),
                ("evidence".into(), json!(c.evidence)),
            ]);
            if let Some(gender) = input.voice_genders.get(&c.id) {
                extra.insert("voiceGender".into(), json!(gender.value));
                extra.insert("voiceGenderSource".into(), json!(gender.source));
            }
            if let Some(facts) = voice_facts.get(&c.id) {
                extra.insert(
                    "priorVoiceFacts".into(),
                    json!(facts.iter().map(|f| f.traits).collect::<Vec<_>>()),
                );
            }
            CoreCharacter {
                id: c.id.clone(),
                name: c.display_name.clone(),
                description: None,
                extra,
            }
        })
        .collect()
}
fn provenance(range: ByteRange) -> Evidence {
    Evidence {
        range,
        reason: "宿主来源定位；不代表模型语义论证".into(),
    }
}
fn offset(range: CoreRange, base: u32) -> Result<ByteRange, RunFailure> {
    Ok(ByteRange {
        start: base
            .checked_add(
                range
                    .start
                    .try_into()
                    .map_err(|_| RunFailure::InvalidResponse)?,
            )
            .ok_or(RunFailure::InvalidResponse)?,
        end: base
            .checked_add(
                range
                    .end
                    .try_into()
                    .map_err(|_| RunFailure::InvalidResponse)?,
            )
            .ok_or(RunFailure::InvalidResponse)?,
    })
}
fn convert(
    analysis: &ValidatedAnalysis,
    binding: &SourceBinding,
    base: u32,
    namespace: &str,
    local: &mut BTreeMap<String, Character>,
    groups: &mut BTreeMap<String, GroupSpeaker>,
    voice_facts: &mut crate::voice_binding::age::Facts,
) -> Result<Vec<Segment>, RunFailure> {
    let mut map = BTreeMap::new();
    for c in &analysis.new_characters {
        c.id.strip_prefix("candidate:")
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
            .ok_or(RunFailure::InvalidResponse)?;
        // Core IDs are stable within a source/ref; application identity is scoped to
        // this analysis intent so a reanalysis cannot collide with an existing candidate.
        let digest = crate::project::hash(format!("{namespace}:{}", c.id).as_bytes());
        let id = uuid::Uuid::parse_str(&digest[..32])
            .map_err(|_| RunFailure::InvalidResponse)?
            .to_string();
        map.insert(&c.id, id.clone());
        let character = Character {
            id: id.clone(),
            project_id: binding.project_id.clone(),
            display_name: c.name.clone(),
            status: CharacterStatus::Candidate,
            revision: 1,
            origin: binding.clone(),
            evidence: c
                .evidence
                .iter()
                .map(|r| offset(*r, base).map(provenance))
                .collect::<Result<_, _>>()?,
        };
        if local.insert(id, character).is_some() {
            return Err(RunFailure::InvalidResponse);
        }
    }
    let identity = |s: &String| map.get(s).unwrap_or(s).clone();
    for (id, records) in &analysis.voice_facts {
        for fact in records {
            let range = offset(
                CoreRange {
                    start: fact.range.start as usize,
                    end: fact.range.end as usize,
                },
                base,
            )?;
            voice_facts
                .entry(identity(id))
                .or_default()
                .push(crate::voice_binding::age::Fact {
                    traits: fact.traits,
                    range,
                });
        }
    }
    analysis
        .segments
        .iter()
        .map(|s| {
            let kind = match s.kind.as_str() {
                "narration" => SegmentKind::Narration,
                "speech" => SegmentKind::Speech,
                "thought" => SegmentKind::Thought,
                _ => return Err(RunFailure::InvalidResponse),
            };
            let attribution = match s.speaker.as_str() {
                "group" => {
                    use super::agent_core::CoreGroupSource;
                    let speech = s.group.as_ref().ok_or(RunFailure::InvalidResponse)?;
                    let group = match &speech.source {
                        CoreGroupSource::New {
                            reference,
                            name,
                            anchor,
                        } => {
                            let digest = crate::project::hash(
                                format!("{namespace}:group:{reference}").as_bytes(),
                            );
                            let id = uuid::Uuid::parse_str(&digest[..32])
                                .map_err(|_| RunFailure::InvalidResponse)?
                                .to_string();
                            let group = GroupSpeaker {
                                id,
                                name: name.clone(),
                                anchor: offset(*anchor, base)?,
                            };
                            if groups
                                .insert(group.id.clone(), group.clone())
                                .is_some_and(|previous| previous != group)
                            {
                                return Err(RunFailure::InvalidResponse);
                            }
                            group
                        }
                        CoreGroupSource::Existing { id } => {
                            groups.get(id).cloned().ok_or(RunFailure::InvalidResponse)?
                        }
                    };
                    Attribution::Group {
                        group,
                        mode: speech.mode,
                    }
                }
                "narrator" => Attribution::Narrator,
                "unknown" if s.candidates.is_empty() => Attribution::Unknown,
                "unknown" => Attribution::Ambiguous {
                    character_ids: s.candidates.iter().map(identity).collect(),
                },
                _ => Attribution::Resolved {
                    character_id: identity(&s.speaker),
                },
            };
            Ok(Segment {
                id: uuid::Uuid::new_v4().to_string(),
                range: offset(
                    CoreRange {
                        start: s.start,
                        end: s.end,
                    },
                    base,
                )?,
                kind,
                attribution,
                review: ReviewStatus::Unreviewed,
                evidence: s
                    .evidence
                    .iter()
                    .map(|r| offset(*r, base).map(provenance))
                    .collect::<Result<_, _>>()?,
                reason: "章节归属建议；证据为宿主来源定位，待人工审阅".into(),
                cue: s.cue,
            })
        })
        .collect()
}

async fn classify_segments_locally(
    emotion: &std::sync::Arc<crate::engine::EmotionSession>,
    text: &str,
    chapter_start: u32,
    segments: &mut [Segment],
    token: &CancellationToken,
) -> Result<(), RunFailure> {
    for chunk in segments.chunks_mut(castglean_emotion::MAX_BATCH) {
        if token.is_cancelled() {
            return Err(RunFailure::Cancelled);
        }
        let (targets, inputs): (Vec<_>, Vec<_>) = chunk
            .iter_mut()
            .filter_map(|segment| {
                if segment.kind == SegmentKind::Unassigned || segment.cue.is_some() {
                    return None;
                }
                let start = segment.range.start as usize;
                let target = text.get(start..segment.range.end as usize)?;
                let context = text.get(chapter_start as usize..start)?;
                (!target.trim().is_empty()).then_some((
                    segment,
                    castglean_emotion::Input {
                        context,
                        text: target,
                    },
                ))
            })
            .unzip();
        let predictions = emotion.predict_batch(&inputs).await;
        for (segment, prediction) in targets.into_iter().zip(predictions) {
            segment.cue = prediction
                .as_ref()
                .map(crate::chapter_audio::NarrationCue::from_prediction);
        }
    }
    Ok(())
}
pub(super) async fn execute(
    db: &DatabaseConnection,
    root: &Path,
    lease: &super::jobs::Job,
    models: Models,
    token: &CancellationToken,
    input: &input::Input,
    text: &str,
) -> Result<(), RunFailure> {
    let context_window = models
        .generation
        .as_ref()
        .and_then(|generation| generation.model.context_window);
    let max_output = models.max_output;
    let binding = &input.dependencies.source;
    let context = json!({
        "characters": input.characters,
        "aliases": input.aliases,
        "groups": input.groups,
        "voiceGenders": input.voice_genders,
    })
    .to_string();
    let plans =
        windows::plan(text, binding, context_window, max_output, context.len()).map_err(failure)?;
    let context_hash = crate::project::hash(context.as_bytes());
    let origin = input.resume_input_id.as_deref().unwrap_or(lease.id());
    let existing = analysis_window::Entity::find()
        .filter(analysis_window::Column::InputId.eq(origin))
        .order_by_asc(analysis_window::Column::Ordinal)
        .all(db)
        .await
        .map_err(|_| RunFailure::StorageFailed)?;
    // Old format-4 JSON rows remain intact and are never interpreted as chapter attribution.
    let (llm_cue, revision) = match existing.first() {
        Some(row) => (row.content.llm_cue, row.content.emotion_revision.clone()),
        None => (
            Some(matches!(models.strategy, EmotionStrategy::Llm)),
            models
                .strategy
                .local()
                .map(|_| castglean_emotion::REVISION.to_owned()),
        ),
    };
    let revision = revision.as_deref();
    // v9/v10 froze just the four original inputs. Never hash current resource availability on retry.
    let configuration = (
        &input.configuration,
        context_window,
        max_output,
        &models.generation,
    );
    let bytes = match llm_cue {
        Some(enabled) => serde_json::to_vec(&(configuration, enabled, revision)),
        None => serde_json::to_vec(&configuration),
    }
    .map_err(|_| RunFailure::InvalidResponse)?;
    let configuration_hash = crate::project::hash(&bytes);
    let valid_record = |record: &WindowRecord| {
        record.validate()
            && record.context_hash == context_hash
            && record.configuration_hash == configuration_hash
            && record.llm_cue == llm_cue
            && record.emotion_revision.as_deref() == revision
    };
    if !existing.is_empty()
        && (existing.len() != plans.len() || existing.iter().any(|r| !valid_record(&r.content)))
    {
        return Err(RunFailure::StaleProject);
    }
    // Persist all planned windows before paid work. Unstarted rows hold only plan identity.
    if existing.is_empty() {
        let tx = db.begin().await.map_err(|_| RunFailure::StorageFailed)?;
        lease.lock(&tx).await.map_err(|_| RunFailure::Cancelled)?;
        store::check_dependencies(
            &tx,
            &input.dependencies,
            input.dependencies.analysis_revision != 0,
        )
        .await
        .map_err(failure)?;
        for (ordinal, plan) in plans.iter().enumerate() {
            analysis_window::ActiveModel {
                id: Set(format!("{origin}:{}", plan.id)),
                input_id: Set(origin.into()),
                ordinal: Set(ordinal as i32),
                content: Set(WindowRecord::planned(
                    windows::identity(plan).map_err(failure)?,
                    context_hash.clone(),
                    configuration_hash.clone(),
                    revision.map(str::to_owned),
                    llm_cue == Some(true),
                )),
                status: Set("pending".into()),
            }
            .insert(&tx)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        }
        tx.commit().await.map_err(|_| RunFailure::StorageFailed)?;
    }
    // Each window is re-read before use. Release the full preflight snapshot first.
    drop(existing);
    let facts = if let Some(parent) = lease.stream_owner() {
        let output = Output::resume(db.clone(), parent.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        Some((output, ToolDispatch::new(db.clone(), parent.clone())))
    } else {
        None
    };
    let persistence = Persistence {
        db: db.clone(),
        lease: lease.clone(),
        dependencies: input.dependencies.clone(),
        facts,
    };
    let mut local = BTreeMap::new();
    let mut voice_facts = BTreeMap::new();
    let mut segments = vec![];
    let mut groups: BTreeMap<_, _> = input
        .groups
        .iter()
        .map(|group| (group.id.clone(), group.clone()))
        .collect();
    for plan in &plans {
        if token.is_cancelled() {
            return Err(RunFailure::Cancelled);
        }
        let source = text
            .get(plan.owned.start as usize..plan.owned.end as usize)
            .ok_or(RunFailure::InvalidResponse)?;
        let aliases = json!({"confirmedAliases":input.aliases,"groups":groups.values().collect::<Vec<_>>(),"readOnlyBefore":text.get(plan.context.start as usize..plan.owned.start as usize),"readOnlyAfter":text.get(plan.owned.end as usize..plan.context.end as usize)});
        let known = roles(input, &local, &voice_facts);
        let id = format!("{origin}:{}", plan.id);
        let row = analysis_window::Entity::find_by_id(&id)
            .one(db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .ok_or(RunFailure::StorageFailed)?;
        let mut record = row.content;
        if !valid_record(&record) || record.plan != windows::identity(plan).map_err(failure)? {
            return Err(RunFailure::StaleProject);
        }
        if let Some(outcome) = record.outcome {
            let mut analysis = outcome.analysis;
            if let Some(saved) = analysis.aliases.as_object_mut() {
                saved.insert("readOnlyBefore".into(), aliases["readOnlyBefore"].clone());
                saved.insert("readOnlyAfter".into(), aliases["readOnlyAfter"].clone());
            }
            if analysis.aliases != aliases
                || known
                    .iter()
                    .any(|character| !analysis.characters.contains(character))
                || analysis.characters.len() != known.len() + analysis.new_characters.len()
            {
                return Err(RunFailure::StaleProject);
            }
            Draft::validate_saved_review(source, analysis.clone(), &outcome.review.result)
                .map_err(|_| RunFailure::InvalidResponse)?;
            segments.extend(convert(
                &analysis,
                binding,
                plan.owned.start,
                &id,
                &mut local,
                &mut groups,
                &mut voice_facts,
            )?);
            continue;
        }
        let window = models.window(&persistence, record.emotion_revision.as_deref());
        let request_cue = llm_cue == Some(true) && models.strategy.allows_llm();
        let draft = Draft::analysis_with_cue(source, known, aliases, request_cue)
            .map_err(|_| RunFailure::InvalidResponse)?;
        let (result, _) = agent_runtime::run(
            models.client.clone(),
            draft.clone(),
            max_output,
            token,
            Some(&window),
            "analysis",
        )
        .await;
        result?;
        let mut analysis = draft
            .lock()
            .map_err(|_| RunFailure::InvalidResponse)?
            .result()
            .map_err(|_| RunFailure::InvalidResponse)?;
        let draft =
            Draft::review(source, analysis.clone()).map_err(|_| RunFailure::InvalidResponse)?;
        let tx = db.begin().await.map_err(|_| RunFailure::StorageFailed)?;
        lease
            .checkpoint(
                &tx,
                json!(ReviewProgress {
                    run_id: lease.id().to_owned(),
                    generation: lease.generation(),
                    review_window_id: id.clone(),
                }),
            )
            .await
            .map_err(|error| match error {
                crate::ai::AiError::Conflict => RunFailure::Cancelled,
                _ => RunFailure::StorageFailed,
            })?;
        tx.commit().await.map_err(|_| RunFailure::StorageFailed)?;
        let (result, _) = agent_runtime::run(
            models.client.clone(),
            draft.clone(),
            max_output,
            token,
            Some(&window),
            "review",
        )
        .await;
        result?;
        let review = draft
            .lock()
            .map_err(|_| RunFailure::InvalidResponse)?
            .review_result()
            .ok_or(RunFailure::InvalidResponse)?;
        segments.extend(convert(
            &analysis,
            binding,
            plan.owned.start,
            &id,
            &mut local,
            &mut groups,
            &mut voice_facts,
        )?);
        if let Some(aliases) = analysis.aliases.as_object_mut() {
            aliases.remove("readOnlyBefore");
            aliases.remove("readOnlyAfter");
        }
        record.outcome = Some(Outcome {
            analysis,
            review: WindowReview {
                source_offset: plan.owned.start,
                result: review,
            },
        });
        let tx = db.begin().await.map_err(|_| RunFailure::StorageFailed)?;
        lease.lock(&tx).await.map_err(|_| RunFailure::Cancelled)?;
        store::check_dependencies(
            &tx,
            &input.dependencies,
            input.dependencies.analysis_revision != 0,
        )
        .await
        .map_err(failure)?;
        analysis_window::ActiveModel {
            id: Set(row.id),
            content: Set(record),
            status: Set("completed".into()),
            ..Default::default()
        }
        .update(&tx)
        .await
        .map_err(|_| RunFailure::StorageFailed)?;
        tx.commit().await.map_err(|_| RunFailure::StorageFailed)?;
    }
    if llm_cue == Some(false)
        && revision == Some(castglean_emotion::REVISION)
        && let Some(emotion) = models.strategy.local()
    {
        classify_segments_locally(emotion, text, binding.start, &mut segments, token).await?;
    }
    let latest = query::load_text(root, binding).await.map_err(failure)?;
    if latest != text {
        return Err(RunFailure::StaleProject);
    }
    if token.is_cancelled() {
        return Err(RunFailure::Cancelled);
    }
    super::publication::publish(
        db,
        lease,
        input,
        segments,
        local.into_values().collect(),
        voice_facts,
        text,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn application_candidates_are_stable_on_resume_and_isolated_between_runs() {
        let source = "“好。”";
        let draft = Draft::analysis(source, vec![], json!({})).unwrap();
        let mut d = draft.lock().unwrap();
        let end = d.input().unwrap()["pieceCount"].as_u64().unwrap() - 1;
        assert_eq!(d.call("finish_analysis",json!({"operationId":"finish","expectedRevision":0,"characters":[{"ref":"new:a","name":"甲","evidence":["p0"]}],"runs":[{"end":end,"kind":"s","speaker":"new:a"}]}))["ok"],true);
        let analysis = d.result().unwrap();
        let binding = SourceBinding {
            project_id: "p".into(),
            chapter_id: "c".into(),
            source_id: "s".into(),
            sha256: crate::project::hash(source.as_bytes()),
            start: 0,
            end: source.len() as u32,
        };
        let mut one = BTreeMap::new();
        let mut resumed = BTreeMap::new();
        let mut other = BTreeMap::new();
        let first = convert(
            &analysis,
            &binding,
            0,
            "run1:w0",
            &mut one,
            &mut BTreeMap::new(),
            &mut BTreeMap::new(),
        )
        .unwrap();
        let second = convert(
            &analysis,
            &binding,
            0,
            "run1:w0",
            &mut resumed,
            &mut BTreeMap::new(),
            &mut BTreeMap::new(),
        )
        .unwrap();
        let third = convert(
            &analysis,
            &binding,
            0,
            "run2:w0",
            &mut other,
            &mut BTreeMap::new(),
            &mut BTreeMap::new(),
        )
        .unwrap();
        assert_eq!(one, resumed);
        assert_ne!(one, other);
        assert_eq!(first[0].attribution, second[0].attribution);
        assert_ne!(first[0].attribution, third[0].attribution);
        assert_eq!(first[0].range.end, source.len() as u32);
        assert!(first[0].evidence[0].reason.contains("不代表模型语义论证"));
    }
}

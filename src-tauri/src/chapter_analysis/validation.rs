//! Pure validation over authoritative source bytes and project-scoped identities.
use super::types::*;
use std::collections::{HashMap, HashSet};

pub(crate) fn range_valid(text: &str, binding: &SourceBinding, range: &ByteRange) -> bool {
    range.start >= binding.start
        && range.end <= binding.end
        && range.start < range.end
        && text.get(range.start as usize..range.end as usize).is_some()
}

pub(crate) fn validate(
    version: &AnalysisVersion,
    text: &str,
    characters: &[Character],
) -> Result<(), AnalysisError> {
    let invalid = AnalysisError::InvalidData;
    let binding = &version.dependencies.source;
    if !matches!(version.format_version, 1..=5)
        || version.id.is_empty()
        || binding.project_id.is_empty()
        || binding.chapter_id.is_empty()
        || binding.source_id.is_empty()
        || !range_valid(
            text,
            binding,
            &ByteRange {
                start: binding.start,
                end: binding.end,
            },
        )
    {
        return Err(invalid);
    }
    if crate::project::hash(text.as_bytes()) != binding.sha256 {
        return Err(AnalysisError::SourceChanged);
    }
    let known = validate_character_identities(characters, &binding.project_id)?;
    if !version.voice_facts.is_empty() && version.format_version != 5
        || version.voice_facts.iter().any(|(id, facts)| {
            !known.contains(id.as_str())
                || facts.is_empty()
                || facts.iter().any(|f| {
                    f.traits == Default::default()
                        || !range_valid(text, binding, &f.range)
                        || !f
                            .traits
                            .supported_by(&text[f.range.start as usize..f.range.end as usize])
                })
        })
    {
        return Err(invalid);
    }
    validate_segment_partition(version, text, &known)?;
    for p in &version.protections {
        if p.fields.is_empty() || !range_valid(text, binding, &p.range) {
            return Err(invalid);
        }
    }
    Ok(())
}

fn validate_character_identities<'a>(
    characters: &'a [Character],
    project_id: &str,
) -> Result<HashSet<&'a str>, AnalysisError> {
    let invalid = AnalysisError::InvalidData;
    let mut known = HashSet::new();
    for c in characters {
        if c.id.is_empty()
            || c.project_id != project_id
            || c.origin.project_id != project_id
            || c.display_name.trim().is_empty()
            || c.revision == 0
            || !known.insert(c.id.as_str())
        {
            return Err(invalid);
        }
    }
    Ok(known)
}

fn validate_segment_partition(
    version: &AnalysisVersion,
    text: &str,
    known: &HashSet<&str>,
) -> Result<(), AnalysisError> {
    let invalid = AnalysisError::InvalidData;
    let binding = &version.dependencies.source;
    let mut ids = HashSet::new();
    let mut groups = HashMap::new();
    let mut next = binding.start;
    for segment in &version.segments {
        if segment.id.is_empty()
            || !ids.insert(segment.id.as_str())
            || segment.range.start != next
            || !range_valid(text, binding, &segment.range)
        {
            return Err(invalid);
        }
        validate_attribution(segment, version.format_version, known)?;
        if segment.cue.is_some()
            && (version.format_version < 4 || segment.kind == SegmentKind::Unassigned)
        {
            return Err(invalid);
        }
        if let Attribution::Group { group, .. } = &segment.attribution
            && (uuid::Uuid::parse_str(&group.id).is_err()
                || group.name.trim().is_empty()
                || group.name.chars().count() > 120
                || group.name.chars().any(char::is_control)
                || !range_valid(text, binding, &group.anchor)
                || groups
                    .insert(&group.id, group)
                    .is_some_and(|other| other != group))
        {
            return Err(invalid);
        }
        if segment.reason.trim().is_empty()
            || segment.evidence.is_empty()
            || segment
                .evidence
                .iter()
                .any(|e| e.reason.trim().is_empty() || !range_valid(text, binding, &e.range))
        {
            return Err(invalid);
        }
        next = segment.range.end;
    }
    if next != binding.end {
        return Err(invalid);
    }
    Ok(())
}

fn validate_attribution(
    segment: &Segment,
    format_version: u32,
    known: &HashSet<&str>,
) -> Result<(), AnalysisError> {
    let invalid = AnalysisError::InvalidData;
    match (&segment.kind, &segment.attribution) {
        (SegmentKind::Narration, Attribution::Narrator) => {}
        (SegmentKind::Unassigned, Attribution::Unassigned)
            if format_version >= 2 && segment.review == ReviewStatus::Unreviewed => {}
        (SegmentKind::Unassigned, _) | (_, Attribution::Unassigned) => return Err(invalid),
        (SegmentKind::Narration, _) | (_, Attribution::Narrator) => return Err(invalid),
        (SegmentKind::Speech, Attribution::Group { .. }) if format_version >= 3 => {}
        (_, Attribution::Group { .. }) => return Err(invalid),
        (_, Attribution::Resolved { character_id }) if !known.contains(character_id.as_str()) => {
            return Err(invalid);
        }
        (_, Attribution::Ambiguous { character_ids }) => {
            let unique: HashSet<_> = character_ids.iter().collect();
            if unique.len() < 2
                || unique.len() != character_ids.len()
                || character_ids.iter().any(|id| !known.contains(id.as_str()))
            {
                return Err(invalid);
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (String, AnalysisVersion, Vec<Character>) {
        let text = "\u{feff}甲：你好😀！\r\n乙想：e\u{301}。\n\n".to_owned();
        let binding = SourceBinding {
            project_id: "p".into(),
            chapter_id: "c".into(),
            source_id: "s".into(),
            sha256: crate::project::hash(text.as_bytes()),
            start: 0,
            end: text.len() as u32,
        };
        let evidence = Evidence {
            range: ByteRange {
                start: 0,
                end: text.len() as u32,
            },
            reason: "原文".into(),
        };
        let character = Character {
            id: "person".into(),
            project_id: "p".into(),
            display_name: "甲".into(),
            status: CharacterStatus::Candidate,
            revision: 1,
            origin: binding.clone(),
            evidence: vec![evidence.clone()],
        };
        let version = AnalysisVersion {
            voice_facts: Default::default(),
            format_version: 1,
            id: "v".into(),
            parent_id: None,
            run_id: None,
            dependencies: Dependencies {
                source: binding,
                analysis_revision: 0,
                human_revision: 0,
                characters: vec![],
                contexts: vec![],
            },
            segments: vec![Segment {
                id: "segment".into(),
                range: evidence.range.clone(),
                kind: SegmentKind::Speech,
                attribution: Attribution::Resolved {
                    character_id: "person".into(),
                },
                review: ReviewStatus::Unreviewed,
                evidence: vec![evidence],
                reason: "建议".into(),
                cue: None,
            }],
            protections: vec![],
        };
        (text, version, vec![character])
    }
    #[test]
    fn cues_require_a_v4_assigned_segment_and_a_known_label() {
        let (text, mut version, characters) = fixture();
        version.segments[0].cue = Some(crate::chapter_audio::NarrationCue::Joy);
        for old in 1..=3 {
            version.format_version = old;
            assert!(validate(&version, &text, &characters).is_err());
        }
        version.update_format();
        assert_eq!(version.format_version, 4);
        validate(&version, &text, &characters).unwrap();
        let mut wire = serde_json::to_value(&version).unwrap();
        wire["segments"][0]["cue"] = "free-form direction".into();
        assert!(serde_json::from_value::<AnalysisVersion>(wire).is_err());
        version.segments[0].kind = SegmentKind::Unassigned;
        version.segments[0].attribution = Attribution::Unassigned;
        assert!(validate(&version, &text, &characters).is_err());
        version.segments[0].cue = None;
        version.update_format();
        assert_eq!(version.format_version, 2);
        validate(&version, &text, &characters).unwrap();
    }
    #[test]
    fn strict_contract_roundtrip_and_unknown_fields() {
        let (_, version, _) = fixture();
        let mut json = serde_json::to_value(&version).unwrap();
        assert_eq!(
            serde_json::from_value::<AnalysisVersion>(json.clone()).unwrap(),
            version
        );
        json["segments"][0]["rewrittenText"] = "不要保存正文".into();
        assert!(serde_json::from_value::<AnalysisVersion>(json).is_err());
        let mut json = serde_json::to_value(&version).unwrap();
        json["segments"][0]["attribution"]["extra"] = true.into();
        assert!(serde_json::from_value::<AnalysisVersion>(json).is_err());
    }
    #[test]
    fn rejects_cross_project_unknown_identity_and_incompatible_type() {
        let (text, mut v, mut characters) = fixture();
        validate(&v, &text, &characters).unwrap();
        characters[0].project_id = "elsewhere".into();
        assert!(validate(&v, &text, &characters).is_err());
        assert!(validate(&v, &text, &[]).is_err());
        characters[0].project_id = "p".into();
        v.segments[0].kind = SegmentKind::Narration;
        assert!(validate(&v, &text, &characters).is_err());
        v.segments[0].attribution = Attribution::Narrator;
        validate(&v, &text, &characters).unwrap();
    }
    #[test]
    fn same_named_scene_groups_are_distinct_and_require_valid_anchors() {
        let (text, mut version, _) = fixture();
        let split = text.find('乙').unwrap() as u32;
        let mut second = version.segments[0].clone();
        version.segments[0].range.end = split;
        second.id = "second".into();
        second.range.start = split;
        version.segments.push(second);
        for segment in &mut version.segments {
            segment.attribution = Attribution::Group {
                group: GroupSpeaker {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: "众人".into(),
                    anchor: segment.range.clone(),
                },
                mode: GroupSpeechMode::Chorus,
            };
        }
        version.update_format();
        assert_ne!(
            version.segments[0].attribution,
            version.segments[1].attribution
        );
        validate(&version, &text, &[]).unwrap();
        let round_trip = serde_json::from_value(serde_json::to_value(&version).unwrap()).unwrap();
        assert_eq!(version, round_trip);
        let mut invalid = version.clone();
        let Attribution::Group { group, .. } = &mut invalid.segments[1].attribution else {
            unreachable!()
        };
        group.anchor.start += 1;
        assert_eq!(
            validate(&invalid, &text, &[]),
            Err(AnalysisError::InvalidData)
        );
        version.segments[1].kind = SegmentKind::Thought;
        assert_eq!(
            validate(&version, &text, &[]),
            Err(AnalysisError::InvalidData)
        );
    }

    #[test]
    fn coverage_unicode_and_evidence_are_not_normalized() {
        let (text, mut v, chars) = fixture();
        validate(&v, &text, &chars).unwrap();
        assert_eq!(
            v.segments
                .iter()
                .map(|s| &text[s.range.start as usize..s.range.end as usize])
                .collect::<String>(),
            text
        );
        v.segments[0].range.start = 1;
        assert!(validate(&v, &text, &chars).is_err());
        v.segments[0].range.start = 0;
        v.segments[0].evidence[0].range.end += 1;
        assert!(validate(&v, &text, &chars).is_err());
        v.segments[0].evidence[0].range.end -= 1;
        v.segments[0].range.end -= 1;
        assert!(validate(&v, &text, &chars).is_err());
        assert!(validate(&fixture().1, &text.replace("\r\n", "\n"), &chars).is_err());
    }
}

//! Pure casting policy. The transaction adapter supplies the project's current facts.
use std::collections::{BTreeMap, HashMap, HashSet};

use super::{
    pool::CastingPool,
    store::BindingView,
    types::{
        AutomaticBasis::{self, Matched, Narrator, NarratorFallback, Provisional},
        BindingError, BindingOrigin, BindingTarget, EffectiveGender, NarratorFallbackReason,
        VoiceGender, VoiceRef,
    },
};

/// Bindings and effective genders of one project.
#[derive(Default)]
pub(super) struct CastingFacts {
    pub profiles: BTreeMap<String, String>,
    pub bindings: Vec<BindingView>,
    pub genders: BTreeMap<String, EffectiveGender>,
}

pub(super) struct Assignment<'a> {
    pub target: &'a BindingTarget,
    pub voice: &'a VoiceRef,
    pub basis: AutomaticBasis,
    pub reason: Option<NarratorFallbackReason>,
    pub revision: u32,
}

/// How many bindings hold each voice, counted by voice value. Bindings this
/// pass leaves alone keep their voice taken.
#[derive(Default)]
struct Occupied<'a>(HashMap<&'a VoiceRef, usize>);

impl<'a> Occupied<'a> {
    fn count(&self, voice: &VoiceRef) -> usize {
        self.0.get(voice).copied().unwrap_or(0)
    }

    fn claim(&mut self, voice: &'a VoiceRef) {
        *self.0.entry(voice).or_default() += 1;
    }

    fn release(&mut self, voice: &'a VoiceRef) {
        *self.0.entry(voice).or_default() -= 1;
    }
}

/// A character of this chapter with its current binding decoded for the policy.
struct OpenTarget<'a> {
    gender: Option<VoiceGender>,
    old: Option<&'a VoiceRef>,
    basis: AutomaticBasis,
    reason: Option<NarratorFallbackReason>,
    revision: u32,
}

impl<'a> OpenTarget<'a> {
    /// `None` for targets the policy leaves alone: voices a person chose or
    /// adopted, and voices this device cannot use right now.
    fn resolve(
        target: &BindingTarget,
        facts: &'a CastingFacts,
        pool: &CastingPool,
    ) -> Option<Self> {
        let gender = target
            .character_id()
            .and_then(|id| facts.genders.get(id))
            .map(|gender| gender.value);
        let row = facts.bindings.iter().find(|row| row.target == *target);
        let old = row.and_then(|row| row.voice.as_ref());
        let (basis, reason) = match row.and_then(|row| row.origin.as_ref()) {
            Some(BindingOrigin::Automatic { basis, reason, .. }) => (*basis, *reason),
            _ if old.is_some() => return None,
            _ => (Provisional, None),
        };
        if let (Some(binding), Some(voice)) = (row, old)
            && !pool.can_reuse(voice, binding.clone_route.as_ref())
        {
            return None;
        }
        Some(Self {
            gender,
            old,
            basis,
            reason,
            revision: row.map_or(0, |row| row.revision),
        })
    }

    /// The current voice when it is something other than narration reading the part.
    fn distinct_old(&self) -> Option<&'a VoiceRef> {
        self.old.filter(|_| self.basis != NarratorFallback)
    }
}

/// Narration keeps a voice a person chose. Otherwise the book's choice, the
/// current automatic voice, then the primary model's default, in that order.
fn narrator_voice<'a>(
    row: Option<&'a BindingView>,
    occupied: &Occupied<'_>,
    preferred: Option<&'a VoiceRef>,
    profile: &str,
    pool: &'a CastingPool,
) -> Option<&'a VoiceRef> {
    let current = row.and_then(|row| row.voice.as_ref());
    let chosen_by_person = row.is_some_and(|row| {
        row.voice.is_some() && !matches!(row.origin, Some(BindingOrigin::Automatic { .. }))
    });
    if chosen_by_person {
        return current;
    }
    preferred
        .or(current)
        .or_else(|| pool.narrator_avoiding(profile, |voice| occupied.count(voice) > 0))
}

/// The current voice when it already serves the target.
fn retained<'a>(
    open: &OpenTarget<'a>,
    occupied: &Occupied<'_>,
    pool: &CastingPool,
) -> Option<&'a VoiceRef> {
    let voice = open.distinct_old()?;
    let serves = match open.gender {
        None => true,
        // A known gender keeps a voice of that gender which is confirmed, or
        // which no other binding shares.
        Some(gender) => {
            pool.gender(voice) == Some(gender)
                && (open.basis == Matched || occupied.count(voice) == 1)
        }
    };
    serves.then_some(voice)
}

pub(super) fn assign<'a>(
    targets: &'a [BindingTarget],
    facts: &'a CastingFacts,
    pool: &'a CastingPool,
    preferred: Option<&'a VoiceRef>,
) -> Result<Vec<Assignment<'a>>, BindingError> {
    let narrator_row = facts
        .bindings
        .iter()
        .find(|row| row.target == BindingTarget::Narrator);
    let (known, unknown): (Vec<_>, Vec<_>) = targets
        .iter()
        .filter(|target| target.character_id().is_some())
        .filter_map(|target| OpenTarget::resolve(target, facts, pool).map(|open| (target, open)))
        .partition(|(_, open)| open.gender.is_some());
    // A fallback uses the narrator's voice, not a second dedicated voice.
    // Re-evaluate this chapter's fallbacks while keeping other chapters' claims.
    let fallbacks: HashSet<_> = known
        .iter()
        .chain(&unknown)
        .filter(|(_, open)| open.basis == NarratorFallback)
        .map(|(target, _)| *target)
        .collect();
    let mut occupied = Occupied::default();
    for binding in &facts.bindings {
        if binding.target != BindingTarget::Narrator
            && !fallbacks.contains(&binding.target)
            && let Some(voice) = &binding.voice
        {
            occupied.claim(pool.reservation(voice, binding.clone_route.as_ref()));
        }
    }
    let profile = |key: &str| facts.profiles.get(key).map_or("", String::as_str);
    let narrator = narrator_voice(
        narrator_row,
        &occupied,
        preferred,
        profile("narrator"),
        pool,
    );
    let current_narrator = narrator_row.filter(|row| row.voice.as_ref() == narrator);
    let saved_narrator = current_narrator.and_then(|row| row.clone_route.as_ref());
    let ready_narrator = narrator.filter(|voice| match current_narrator {
        Some(_) => pool.can_reuse(voice, saved_narrator),
        None => pool.contains(voice),
    });
    if let Some(voice) = narrator {
        occupied.claim(pool.reservation(voice, saved_narrator));
    }
    let mut changes = Vec::new();
    let mut narrator_required = targets.contains(&BindingTarget::Narrator);
    // Known genders choose first. Each group keeps the chapter's first-appearance order.
    for (target, open) in known.into_iter().chain(unknown) {
        let own_claim = open.distinct_old();
        let choice = pool.best_role(
            narrator,
            target,
            profile(&crate::tts_routing::target_key(target)),
            retained(&open, &occupied, pool),
            |voice| {
                let free = occupied.count(voice) <= usize::from(own_claim == Some(voice));
                free && open
                    .gender
                    .is_none_or(|gender| pool.gender(voice) == Some(gender))
            },
        );
        let (voice, basis, reason) = if let Some(voice) = choice {
            let basis = if open.gender.is_some() {
                Matched
            } else {
                Provisional
            };
            (voice, basis, None)
        } else if let Some(voice) = open.distinct_old() {
            (voice, Provisional, None)
        } else {
            narrator_required = true;
            let voice = ready_narrator.ok_or(BindingError::InvalidVoiceRef)?;
            let reason = if open.gender.is_some() {
                NarratorFallbackReason::NoMatchingVoice
            } else {
                NarratorFallbackReason::NoVoice
            };
            (voice, NarratorFallback, Some(reason))
        };
        if (open.old, open.basis, open.reason) == (Some(voice), basis, reason) {
            continue;
        }
        if let Some(old) = own_claim {
            occupied.release(old);
        }
        occupied.claim(voice);
        changes.push(Assignment {
            target,
            voice,
            basis,
            reason,
            revision: open.revision,
        });
    }
    // Preflight validates the saved route independently. Closing personal casting
    // removes a voice from new choices, not from a book that already uses it.
    // New fallback assignments above still require a current pool entry.
    if narrator_required && saved_narrator.is_none() {
        let voice = ready_narrator.ok_or(BindingError::InvalidVoiceRef)?;
        if narrator_row.and_then(|row| row.voice.as_ref()) != Some(voice) {
            changes.insert(
                0,
                Assignment {
                    target: &BindingTarget::Narrator,
                    voice,
                    basis: Narrator,
                    reason: None,
                    revision: narrator_row.map_or(0, |row| row.revision),
                },
            );
        }
    }
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::super::types::VoiceGenderSource;
    use super::*;

    fn preset(voice: &str) -> VoiceRef {
        VoiceRef::Preset {
            backend: "kokoro".into(),
            model: "1.1-zh-g2pw".into(),
            voice: voice.into(),
        }
    }

    fn role(id: &str) -> BindingTarget {
        BindingTarget::Character {
            character_id: id.into(),
        }
    }

    fn automatic(target: BindingTarget, voice: VoiceRef, basis: AutomaticBasis) -> BindingView {
        BindingView {
            clone_route: None,
            binding_id: "binding".into(),
            target,
            revision: 7,
            voice: Some(voice),
            origin: Some(BindingOrigin::Automatic {
                run_id: "old".into(),
                basis,
                reason: None,
            }),
            updated_at: "1".into(),
        }
    }

    fn male(id: &str) -> BTreeMap<String, EffectiveGender> {
        BTreeMap::from([(
            id.into(),
            EffectiveGender {
                value: VoiceGender::Male,
                source: VoiceGenderSource::Analysis,
            },
        )])
    }

    fn facts(
        genders: BTreeMap<String, EffectiveGender>,
        bindings: Vec<BindingView>,
    ) -> CastingFacts {
        CastingFacts {
            bindings,
            genders,
            ..Default::default()
        }
    }

    #[test]
    fn a_saved_recording_claims_its_alias_even_when_the_local_id_or_model_differs() {
        use crate::engine::InferenceDevice;
        use crate::voice_binding::{CloneRoute, LibraryRole};
        let alias = |id: &str, hash: &str| LibraryRole {
            id: id.into(),
            route: CloneRoute {
                backend: "qwen".into(),
                model: "1.7b-base".into(),
                revision: "r1".into(),
                fingerprint: hash.repeat(64),
            },
            gender: Some(VoiceGender::Male),
            narrator: None,
            description: None,
            device: InferenceDevice::Metal,
        };
        let mut pool = CastingPool::from_voices(&[]);
        pool.add_role(alias("duplicate", "a"));
        pool.add_role(alias("free", "b"));
        let targets = [role("new")];
        for target in [BindingTarget::Narrator, role("absent")] {
            let mut saved = automatic(
                target,
                VoiceRef::Library {
                    id: "manual-id".into(),
                },
                Matched,
            );
            saved.origin = Some(BindingOrigin::Manual);
            saved.clone_route = Some(CloneRoute {
                backend: "voxcpm".into(),
                model: "2b-q8_0".into(),
                revision: "r2".into(),
                fingerprint: "a".repeat(64),
            });
            let current = facts(male("new"), vec![saved]);
            // With no narrator binding a book preference is needed to avoid
            // reserving another voice for narration in this fixture.
            let external = preset("zf_001");
            let changes = assign(&targets, &current, &pool, Some(&external)).unwrap();
            assert_eq!(changes.len(), 1);
            assert_eq!(changes[0].voice, &VoiceRef::Library { id: "free".into() });
        }
    }

    #[test]
    fn a_saved_clone_can_continue_but_cannot_be_lent_to_another_role() {
        let narrator = VoiceRef::Library {
            id: "private-id".into(),
        };
        let mut row = automatic(BindingTarget::Narrator, narrator, Narrator);
        let empty = CastingPool::from_voices(&[]);
        let targets = [BindingTarget::Narrator, role("new")];
        let unconfirmed = facts(BTreeMap::new(), vec![row.clone()]);
        assert!(assign(&targets[..1], &unconfirmed, &empty, None).is_err());
        row.clone_route = Some(super::super::types::CloneRoute {
            backend: "qwen".into(),
            model: "1.7b-base".into(),
            revision: "r1".into(),
            fingerprint: "a".repeat(64),
        });
        let saved = facts(BTreeMap::new(), vec![row]);
        assert!(
            assign(&targets[..1], &saved, &empty, None)
                .unwrap()
                .is_empty()
        );
        assert!(matches!(
            assign(&targets, &saved, &empty, None),
            Err(BindingError::InvalidVoiceRef)
        ));
        let alternative = preset("zf_001");
        let pool = CastingPool::from_voices(std::slice::from_ref(&alternative));
        let changes = assign(&targets, &saved, &pool, None).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].target, &targets[1]);
        assert_eq!(changes[0].voice, &alternative);
        let replacement = assign(&targets[..1], &saved, &pool, Some(&alternative)).unwrap();
        assert_eq!(replacement.len(), 1);
        assert_eq!(replacement[0].voice, &alternative);
        assert!(assign(&targets[..1], &saved, &empty, Some(&alternative)).is_err());
    }

    #[test]
    fn known_roles_choose_before_unknown_roles_and_narration_is_reserved() {
        let female = preset("zf_001");
        let other = preset("zf_002");
        let male_voice = preset("zm_001");
        let pool = CastingPool::from_voices(&[female.clone(), male_voice.clone(), other.clone()]);
        let targets = [role("unknown"), role("known"), BindingTarget::Narrator];
        let facts = facts(male("known"), vec![]);
        let changes = assign(&targets, &facts, &pool, None).unwrap();
        let voices: Vec<_> = changes
            .iter()
            .map(|change| (change.target, change.voice, change.basis))
            .collect();
        assert_eq!(
            voices,
            [
                (&BindingTarget::Narrator, &female, Narrator),
                (&targets[1], &male_voice, Matched),
                (&targets[0], &other, Provisional),
            ]
        );
    }

    #[test]
    fn gender_correction_releases_the_old_voice_only_after_replacement() {
        let narrator = preset("zf_001");
        let old = preset("zf_002");
        let male_voice = preset("zm_001");
        let targets = [role("known"), role("unknown")];
        let previous = [automatic(targets[0].clone(), old.clone(), Provisional)];
        let pool = CastingPool::from_voices(&[narrator.clone(), old.clone(), male_voice.clone()]);
        let facts = facts(male("known"), previous.to_vec());
        let changes = assign(&targets, &facts, &pool, None).unwrap();
        assert_eq!(changes[0].voice, &male_voice);
        assert_eq!(changes[0].revision, 7);
        assert_eq!(changes[1].voice, &old);

        let limited = CastingPool::from_voices(&[narrator.clone(), old]);
        let changes = assign(&targets, &facts, &limited, None).unwrap();
        assert!(changes.iter().all(|change| change.target != &targets[0]));
        assert_eq!(changes[1].voice, &narrator);
        assert_eq!(changes[1].basis, NarratorFallback);
    }

    #[test]
    fn provisional_voice_already_matching_is_retained_and_marked_matched() {
        let voice = preset("zm_001");
        let targets = [role("known")];
        let previous = [automatic(targets[0].clone(), voice.clone(), Provisional)];
        let pool = CastingPool::from_voices(&[preset("zf_001"), voice.clone(), preset("zm_002")]);
        let known = facts(male("known"), previous.to_vec());
        let changes = assign(&targets, &known, &pool, None).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].voice, &voice);
        assert_eq!(changes[0].basis, Matched);

        let unknown = facts(BTreeMap::new(), previous.to_vec());
        assert!(assign(&targets, &unknown, &pool, None).unwrap().is_empty());
    }

    #[test]
    fn switching_narrator_frees_its_old_voice_for_a_known_character_first() {
        let old = preset("zm_001");
        let new = preset("zf_001");
        let pool = CastingPool::from_voices(&[old.clone(), new.clone()]);
        let targets = [role("unknown"), role("hero"), BindingTarget::Narrator];
        let facts = CastingFacts {
            profiles: Default::default(),
            bindings: vec![
                automatic(
                    BindingTarget::Narrator,
                    old.clone(),
                    AutomaticBasis::Narrator,
                ),
                automatic(
                    role("unknown"),
                    old.clone(),
                    AutomaticBasis::NarratorFallback,
                ),
            ],
            genders: male("hero"),
        };
        let changes = assign(&targets, &facts, &pool, Some(&new)).unwrap();
        assert_eq!(changes[0].voice, &new);
        assert_eq!(changes[1].target, &role("hero"));
        assert_eq!(changes[1].voice, &old);
        assert_eq!(changes[1].basis, Matched);
        assert_eq!(changes[2].target, &role("unknown"));
        assert_eq!(changes[2].voice, &new);
        assert_eq!(changes[2].basis, NarratorFallback);
    }

    #[test]
    fn narrator_fallback_is_reassessed_and_off_chapter_voices_remain_occupied() {
        let narrator = preset("zf_001");
        let male_voice = preset("zm_001");
        let pool = CastingPool::from_voices(&[narrator.clone(), male_voice.clone()]);
        let targets = [role("hero")];
        let fallback = automatic(targets[0].clone(), narrator, NarratorFallback);
        let occupied = automatic(role("elsewhere"), male_voice.clone(), Matched);
        let both = facts(male("hero"), vec![fallback.clone(), occupied]);
        let changes = assign(&targets, &both, &pool, None).unwrap();
        assert_eq!(changes[1].target, &targets[0]);
        assert_eq!(
            changes[1].reason,
            Some(NarratorFallbackReason::NoMatchingVoice)
        );

        let alone = facts(male("hero"), vec![fallback]);
        let changes = assign(&targets, &alone, &pool, None).unwrap();
        assert_eq!(changes[0].voice, &male_voice);
        assert_eq!(changes[0].basis, Matched);
    }

    #[test]
    fn a_changed_gender_recasts_a_matched_voice_only_when_a_replacement_exists() {
        let narrator = preset("zf_001");
        let female = preset("zf_002");
        let male_voice = preset("zm_001");
        let targets = [role("known")];
        let facts = facts(
            male("known"),
            vec![automatic(targets[0].clone(), female.clone(), Matched)],
        );

        let full =
            CastingPool::from_voices(&[narrator.clone(), female.clone(), male_voice.clone()]);
        let changes = assign(&targets, &facts, &full, None).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].voice, &male_voice);
        assert_eq!(changes[0].basis, Matched);

        let limited = CastingPool::from_voices(&[narrator, female.clone()]);
        let changes = assign(&targets, &facts, &limited, None).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].voice, &female);
        assert_eq!(changes[0].basis, Provisional);
    }

    #[test]
    fn a_still_valid_match_is_left_alone() {
        let voice = preset("zm_001");
        let targets = [role("known")];
        let facts = facts(
            male("known"),
            vec![automatic(targets[0].clone(), voice.clone(), Matched)],
        );
        let pool = CastingPool::from_voices(&[preset("zf_001"), voice, preset("zm_002")]);
        assert!(assign(&targets, &facts, &pool, None).unwrap().is_empty());
    }
}

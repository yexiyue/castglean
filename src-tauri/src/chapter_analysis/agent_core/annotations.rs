//! Validate, apply and finish a set of annotations on the draft.
use super::*;
impl Draft {
    pub(super) fn patch(&mut self, p: Patch, args: Value) -> Result<Value> {
        ensure!(
            self.state.evaluation_task != "review",
            Code::ReviewIsReadOnly
        );
        let (fingerprint, replay) = self.operation("patch_annotations", &p.operation_id, &args)?;
        if let Some(reply) = replay {
            return Ok(reply);
        }
        ensure!(p.expected_revision <= self.revision, Code::RevisionConflict);
        ensure!(!p.segments.is_empty(), Code::SegmentsRequired);
        let assignments = p
            .segments
            .iter()
            .enumerate()
            .map(|(index, segment)| {
                ensure!(!segment.pieces.is_empty(), Code::PiecesRequired);
                segment
                    .pieces
                    .iter()
                    .map(|id| self.index(id))
                    .collect::<Result<Vec<_>>>()
                    .map_err(|e| located(e, json!({"segmentIndex":index})))
            })
            .collect::<Result<Vec<_>>>()?;
        // Preflight the complete batch, including duplicate IDs within one label.
        // A pair (i, i) denotes a repeated assignment inside segment i.
        let mut owners: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let mut conflicts: BTreeMap<(usize, usize), BTreeSet<usize>> = BTreeMap::new();
        for (index, indices) in assignments.iter().enumerate() {
            for piece in indices {
                let prior = owners.entry(*piece).or_default();
                for previous in prior.iter() {
                    conflicts
                        .entry((*previous, index))
                        .or_default()
                        .insert(*piece);
                }
                if !prior.contains(&index) {
                    prior.push(index);
                }
            }
        }
        if !conflicts.is_empty() {
            let groups = conflicts
                .iter()
                .take(16)
                .map(|((a, b), pieces)| {
                    json!({
                        "segmentIndices":[a,b], "pieceCount":pieces.len(),
                        "pieceIds":pieces.iter().map(|i| &self.pieces[*i].id).collect::<Vec<_>>()
                    })
                })
                .collect::<Vec<_>>();
            return Err(located(
                anyhow::anyhow!(Code::OverlappingSegments),
                json!({
                    "segmentIndex":conflicts.keys().next().map(|(_, b)| b),
                    "conflictCount":conflicts.len(),"conflicts":groups,
                    "conflictsTruncated":conflicts.len()>16
                }),
            ));
        }
        let touched = owners.keys().copied().collect::<BTreeSet<_>>();
        let mut candidate = Vec::new();
        for (index, (s, mut indices)) in p.segments.into_iter().zip(assignments).enumerate() {
            let validated = (|| -> Result<Vec<Segment>> {
                ensure!(
                    s.speaker == "unknown" || args["segments"][index].get("candidates").is_none(),
                    Code::CandidatesRequireUnknown
                );
                ensure!(!s.reason.trim().is_empty(), Code::EvidenceReasonRequired);
                for piece in &indices {
                    ensure!(
                        self.piece_revisions[*piece] <= p.expected_revision,
                        Code::RevisionConflict
                    );
                }
                let evidence = s
                    .evidence
                    .iter()
                    .map(|id| self.range(id, id))
                    .collect::<Result<Vec<_>>>()?;
                ensure!(
                    !args["segments"][index]
                        .get("candidates")
                        .is_some_and(|v| v.as_array().is_some_and(|a| a.len() < 2)),
                    Code::AmbiguousCandidates
                );
                let cue = self.validated_cue(s.cue, Code::PatchArguments)?;
                indices.sort_unstable();
                let mut ranges: Vec<Range> = Vec::new();
                for piece in indices {
                    let p = &self.pieces[piece];
                    if let Some(last) = ranges.last_mut()
                        && last.end == p.start
                    {
                        last.end = p.end;
                    } else {
                        ranges.push(Range {
                            start: p.start,
                            end: p.end,
                        });
                    }
                }
                let mut segments = Vec::new();
                for range in ranges {
                    let segment = Segment {
                        start: range.start,
                        end: range.end,
                        kind: s.kind.clone(),
                        speaker: self.resolve_identity(&s.speaker),
                        candidates: s
                            .candidates
                            .as_deref()
                            .unwrap_or_default()
                            .iter()
                            .map(|id| self.resolve_identity(id))
                            .collect(),
                        evidence: evidence.clone(),
                        group: None,
                        cue,
                    };
                    self.state
                        .validate_segments(std::slice::from_ref(&segment), range)?;
                    segments.push(segment);
                }
                Ok(segments)
            })()
            .map_err(|e| {
                located(
                    e,
                    json!({"segmentIndex":index,
                "offendingIds":s.pieces.iter().take(16).collect::<Vec<_>>()}),
                )
            })?;
            candidate.extend(validated);
        }
        // A contiguous union of submitted ranges may replace a whole old segment,
        // but a sparse batch must never erase the untouched middle of that segment.
        for old in &self.segments {
            let pieces = self
                .pieces
                .iter()
                .enumerate()
                .filter(|(_, p)| p.start < old.end && p.end > old.start)
                .map(|(i, _)| i)
                .collect::<Vec<_>>();
            if pieces.iter().any(|i| touched.contains(i))
                && !pieces.iter().all(|i| touched.contains(i))
            {
                return Err(located(
                    anyhow::anyhow!(Code::ExistingSegmentCrossesPatchBoundary),
                    json!({"offendingIds":pieces.iter().map(|i| &self.pieces[*i].id).take(16).collect::<Vec<_>>(),
                            "existingRange":{"from":pieces.first().map(|i| &self.pieces[*i].id),
                                "to":pieces.last().map(|i| &self.pieces[*i].id)}}),
                ));
            }
        }
        // All fallible validation is complete. Keep unaffected annotations in place.
        self.segments
            .retain(|s| !candidate.iter().any(|c| s.start < c.end && s.end > c.start));
        self.segments.extend(candidate);
        self.segments.sort_by_key(|s| s.start);
        self.revision += 1;
        for i in touched {
            self.piece_revisions[i] = self.revision;
        }
        let reply = json!({"ok":true,"revision":self.revision,"segmentCount":self.segments.len()});
        self.operations
            .insert(p.operation_id, (fingerprint, reply.clone()));
        Ok(reply)
    }
    pub(super) fn check(&mut self) -> Value {
        if self.state.evaluation_task == "review" {
            return json!({"ok":true,"revision":self.revision,"readOnly":true,"readyForReview":true});
        }
        let missing = self
            .pieces
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                !self
                    .segments
                    .iter()
                    .any(|s| s.start <= p.start && s.end >= p.end)
            })
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        let mut missing_ranges = Vec::new();
        let mut cursor = 0;
        while cursor < missing.len() {
            let first = missing[cursor];
            let mut last = first;
            cursor += 1;
            while cursor < missing.len() && missing[cursor] == last + 1 {
                last = missing[cursor];
                cursor += 1;
            }
            missing_ranges.push(json!({"from":self.pieces[first].id,"to":self.pieces[last].id,"count":last-first+1}));
        }
        let valid = self
            .state
            .validate_segments(
                &self.segments,
                Range {
                    start: 0,
                    end: self.state.source.text.len(),
                },
            )
            .is_ok();
        self.first_check_valid.get_or_insert(valid);
        if !valid {
            self.repair_rounds += 1;
        }
        json!({"ok":valid,"revision":self.revision,"missingIds":missing.iter().take(512).map(|i| &self.pieces[*i].id).collect::<Vec<_>>(),"missingRanges":missing_ranges,"missingCount":missing.len(),"missingIdsTruncated":missing.len()>512,"repairRounds":self.repair_rounds,"segmentCount":self.segments.len(),"error":if valid{Value::Null}else{json!("incomplete_draft")}})
    }
    pub(super) fn finish(&mut self, f: Finish, raw: Value) -> Result<Value> {
        ensure!(f.expected_revision == self.revision, Code::RevisionConflict);
        if self.state.evaluation_task == "review" {
            let candidate = &self
                .state
                .review_input
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!(Code::ReviewInput))?
                .segments;
            let mut issues = Vec::new();
            let mut ids = BTreeSet::new();
            for (index, issue) in f.issues.into_iter().enumerate() {
                ensure!(
                    issue.suggestion.speaker == "unknown"
                        || raw["issues"][index]["suggestion"]
                            .get("candidates")
                            .is_none(),
                    Code::CandidatesRequireUnknown
                );
                ensure!(
                    !raw["issues"][index]["suggestion"]
                        .get("candidates")
                        .is_some_and(|v| v.as_array().is_some_and(|a| a.len() < 2)),
                    Code::AmbiguousCandidates
                );
                if self.compact {
                    ensure!(
                        issue.suggestion.speaker == "unknown"
                            || issue
                                .suggestion
                                .candidates
                                .as_ref()
                                .is_none_or(Vec::is_empty),
                        Code::CandidatesRequireUnknown
                    );
                }
                ensure!(
                    ids.insert(issue.target_id.clone()),
                    Code::DuplicateReviewTarget
                );
                let s = issue
                    .target_id
                    .strip_prefix('r')
                    .and_then(|s| s.parse::<usize>().ok())
                    .filter(|i| format!("r{i}") == issue.target_id)
                    .and_then(|i| candidate.get(i))
                    .ok_or_else(|| anyhow::anyhow!(Code::UnknownReviewTarget))?;
                let mut speaker = self.resolve_identity(&issue.suggestion.speaker);
                let group = if let Some(mode) = issue.suggestion.group_mode {
                    let source = candidate
                        .iter()
                        .find_map(|segment| {
                            segment
                                .group
                                .as_ref()
                                .filter(|group| group.source.reference() == speaker)
                                .map(|group| group.source.clone())
                        })
                        .ok_or(Code::Identity)?;
                    speaker = "group".into();
                    Some(dto::CoreGroupSpeech { source, mode })
                } else {
                    None
                };
                issues.push(Issue {
                    start: s.start,
                    end: s.end,
                    category: "speaker".into(),
                    certainty: "uncertain".into(),
                    suggestion: Some(Suggestion {
                        kind: issue.suggestion.kind,
                        speaker,
                        group,
                        candidates: issue
                            .suggestion
                            .candidates
                            .as_deref()
                            .unwrap_or_default()
                            .iter()
                            .map(|id| self.resolve_identity(id))
                            .collect(),
                    }),
                });
            }
            let review = Review { issues };
            self.state.validate_review(&review, candidate)?;
            self.review = Some(review);
        } else {
            ensure!(f.issues.is_empty(), Code::AnalysisCannotSubmitReview);
            let checked = self.check();
            if checked["ok"] != true {
                return Ok(checked);
            }
        }
        self.done = true;
        Ok(
            json!({"ok":true,"completed":true,"revision":self.revision,"humanConfirmed":false,"published":false}),
        )
    }
}

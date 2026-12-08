//! Deterministic partition edits. No persistence, model, queue or UI types.
use super::detection::{self, HeadingRule, ImportIssue};
use super::{Correction, ProjectDocument, ProjectError, Volume};
use std::collections::HashSet;
use tokio_util::sync::CancellationToken;

fn preserve_exclusions(
    source: &super::Source,
    exclusions: &[super::cleanup::CleanupCandidate],
    chapters: &mut Vec<super::Chapter>,
    issues: &mut Vec<ImportIssue>,
) -> Result<(), ProjectError> {
    let mut ranges: HashSet<_> = exclusions
        .iter()
        .map(|item| &item.chapter)
        .filter(|chapter| chapter.source_id == source.id)
        .map(|chapter| (chapter.start, chapter.end))
        .collect();
    if ranges.is_empty() {
        return Ok(());
    }
    chapters.retain(|chapter| !ranges.remove(&(chapter.start, chapter.end)));
    if !ranges.is_empty() {
        return Err(ProjectError::Conflict);
    }
    *issues = detection::issues_for_chapters(source, chapters);
    Ok(())
}

pub(super) fn volume_at(volumes: &[Volume], source_id: &str, line: u32) -> Option<String> {
    volumes
        .iter()
        .filter(|volume| volume.source_id == source_id && volume.line <= line)
        .max_by_key(|volume| volume.line)
        .map(|volume| volume.id.clone())
}

pub(crate) fn regroup(document: &mut ProjectDocument) {
    let project = &mut document.project;
    for chapter in &mut project.chapters {
        let line = chapter.heading.unwrap_or(0);
        let explicit_group = project
            .corrections
            .iter()
            .find(|correction| {
                correction.source_id == chapter.source_id
                    && Some(correction.line) == chapter.heading
            })
            .and_then(|correction| correction.volume_id.clone());
        chapter.volume_id =
            explicit_group.or_else(|| volume_at(&project.volumes, &chapter.source_id, line));
    }
}

pub(crate) fn patch_boundaries(
    document: &mut ProjectDocument,
    current_issues: &mut Vec<ImportIssue>,
    patches: Vec<Correction>,
    token: &CancellationToken,
) -> Result<(), ProjectError> {
    for patch in &patches {
        if document.project.excluded_chapters.iter().any(|item| {
            let chapter = &item.chapter;
            chapter.source_id == patch.source_id && chapter.heading.unwrap_or(0) == patch.line
        }) {
            return Err(ProjectError::Conflict);
        }
    }
    let affected: HashSet<_> = patches.iter().map(|p| p.source_id.clone()).collect();
    for patch in patches {
        document
            .project
            .corrections
            .retain(|c| c.source_id != patch.source_id || c.line != patch.line);
        document.project.corrections.push(patch);
    }
    for source in document
        .project
        .sources
        .iter()
        .filter(|s| affected.contains(&s.id))
    {
        let previous: Vec<_> = document
            .project
            .chapters
            .iter()
            .chain(
                document
                    .project
                    .excluded_chapters
                    .iter()
                    .map(|item| &item.chapter),
            )
            .filter(|c| c.source_id == source.id)
            .cloned()
            .collect();
        let mut boundaries: Vec<_> = previous
            .iter()
            .filter_map(|c| {
                c.heading.map(|line| Correction {
                    source_id: source.id.clone(),
                    line,
                    include: true,
                    title: Some(c.title.clone()),
                    volume_id: c.volume_id.clone(),
                })
            })
            .collect();
        boundaries.extend(
            document
                .project
                .corrections
                .iter()
                .filter(|c| c.source_id == source.id)
                .cloned(),
        );
        let detection::Detection {
            mut chapters,
            mut issues,
            ..
        } = detection::detect(source, &[], &boundaries, &previous, token)?;
        preserve_exclusions(
            source,
            &document.project.excluded_chapters,
            &mut chapters,
            &mut issues,
        )?;
        for chapter in &mut chapters {
            if let Some(line) = chapter.heading {
                if chapter.volume_id.is_none() {
                    chapter.volume_id = volume_at(&document.project.volumes, &source.id, line);
                }
            } else if let Some(old) = previous
                .iter()
                .find(|old| old.heading.is_none() && old.start == chapter.start)
            {
                chapter.title = old.title.clone();
            }
        }
        let position = document
            .project
            .chapters
            .iter()
            .position(|c| c.source_id == source.id)
            .ok_or(ProjectError::InvalidProject)?;
        document
            .project
            .chapters
            .retain(|c| c.source_id != source.id);
        document
            .project
            .chapters
            .splice(position..position, chapters);
        current_issues.retain(|i| i.source_id != source.id);
        current_issues.extend(issues);
    }
    document.validate()
}

pub(crate) fn recalculate(
    document: &mut ProjectDocument,
    rules: &[HeadingRule],
    single_chapter_sources: &[String],
    current_issues: &mut Vec<ImportIssue>,
    token: &CancellationToken,
) -> Result<(), ProjectError> {
    let p = &mut document.project;
    let mut chapters = Vec::new();
    let mut volumes: Vec<_> = p.volumes.iter().filter(|v| v.manual).cloned().collect();
    let mut issues = Vec::new();
    let previous: Vec<_> = p
        .chapters
        .iter()
        .chain(p.excluded_chapters.iter().map(|item| &item.chapter))
        .cloned()
        .collect();
    for source in &p.sources {
        let detection::Detection {
            chapters: mut c,
            volumes: v,
            issues: mut i,
        } = detection::detect(
            source,
            if single_chapter_sources.contains(&source.id) {
                &[]
            } else {
                rules
            },
            &p.corrections,
            &previous,
            token,
        )?;
        preserve_exclusions(source, &p.excluded_chapters, &mut c, &mut i)?;
        chapters.extend(c);
        volumes.extend(v.into_iter().filter(|volume| {
            !p.volumes
                .iter()
                .any(|v| v.manual && v.source_id == volume.source_id && v.line == volume.line)
        }));
        issues.extend(i);
    }
    p.chapters = chapters;
    p.volumes = volumes;
    regroup(document);
    *current_issues = issues;
    document.validate()
}

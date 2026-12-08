//! Deterministic chapter detection. Every boundary refers to an existing immutable source line.
use super::{Chapter, Correction, ProjectError, Source, Volume, line_ranges};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HeadingRule {
    pub name: String,
    pub pattern: String,
    pub kind: RuleKind,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RuleKind {
    Chapter,
    Volume,
    Exclude,
}
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportIssue {
    pub source_id: String,
    pub line: u32,
    pub kind: String,
}

pub(crate) fn builtin() -> Vec<HeadingRule> {
    [("中文章节", r"^第[0-9零〇一二两三四五六七八九十百千万]{1,12}[章节回话](?:\s|[：:、.．]|$)", RuleKind::Chapter),
     ("英文章节", r"(?i)^chapter\s+[0-9ivxlcdm]+(?:\s|[.:：]|$)", RuleKind::Chapter),
     ("特殊章节", r"^(?:序章|楔子|引子|序言|前言|尾声|后记|终章|番外)(?:\s|[：:、.．0-9一二三四五六七八九十]|$)", RuleKind::Chapter),
     ("分卷", r"^(?:第[0-9零〇一二两三四五六七八九十百千万]{1,12}[卷部篇]|[上中下][卷部篇])(?:\s|[：:、.．]|$)", RuleKind::Volume)]
        .into_iter().map(|(name, pattern, kind)| HeadingRule { name: name.into(), pattern: pattern.into(), kind }).collect()
}

fn line_text<'a>(
    source: &'a Source,
    lines: &[(u32, u32)],
    line: u32,
) -> Result<&'a str, ProjectError> {
    let (a, b) = *lines
        .get(line as usize)
        .ok_or(ProjectError::InvalidProject)?;
    Ok(&source.text[a as usize..b as usize])
}

fn chapter_number(title: &str) -> Option<u32> {
    let number = if let Some(rest) = title.strip_prefix('第') {
        rest.split(['章', '节', '回', '话']).next()?
    } else {
        title.strip_prefix('【')?.split_once('】')?.0
    };
    parse_chapter_number(number)
}

fn chinese_digit(character: char) -> Option<u32> {
    match character {
        '〇' => Some(0),
        '两' => Some(2),
        c => "零一二三四五六七八九"
            .chars()
            .position(|digit| digit == c)
            .map(|digit| digit as u32),
    }
}

pub(super) fn parse_chapter_number(number: &str) -> Option<u32> {
    if number.is_empty() {
        return None;
    }
    if let Ok(value) = number.parse() {
        return Some(value);
    }
    if !number.contains(['十', '百', '千', '万']) {
        return number.chars().try_fold(0u32, |value, character| {
            value
                .checked_mul(10)?
                .checked_add(chinese_digit(character)?)
        });
    }
    let mut section = 0u32;
    let mut digit = 0u32;
    let mut total = 0u32;
    for character in number.chars() {
        match character {
            '十' | '百' | '千' => {
                let unit = match character {
                    '十' => 10,
                    '百' => 100,
                    _ => 1000,
                };
                section = section.checked_add(digit.max(1).checked_mul(unit)?)?;
                digit = 0;
            }
            '万' => {
                total = total.checked_add(section.checked_add(digit)?.checked_mul(10_000)?)?;
                section = 0;
                digit = 0;
            }
            _ => digit = chinese_digit(character)?,
        }
    }
    total.checked_add(section)?.checked_add(digit)
}

pub(crate) struct Detection {
    pub chapters: Vec<Chapter>,
    pub volumes: Vec<Volume>,
    pub issues: Vec<ImportIssue>,
}

pub(crate) fn detect(
    source: &Source,
    rules: &[HeadingRule],
    corrections: &[Correction],
    previous: &[Chapter],
    cancel: &CancellationToken,
) -> Result<Detection, ProjectError> {
    let compiled = compile_rules(rules)?;
    let lines = line_ranges(&source.text);
    let (mut headings, volumes) = scan_headings(source, &lines, &compiled, cancel)?;
    apply_corrections(source, &lines, corrections, &mut headings)?;
    let issues = heading_issues(source, &lines, &headings);
    let starts = chapter_starts(source, &lines, &headings);
    let chapters = assemble_chapters(source, &starts, previous, corrections, &volumes);
    Ok(Detection {
        chapters,
        volumes,
        issues,
    })
}

type Headings = BTreeMap<u32, String>;
type ChapterStart = (u32, String, Option<u32>);

fn compile_rules(rules: &[HeadingRule]) -> Result<Vec<(RuleKind, Regex)>, ProjectError> {
    if rules.len() > 32 {
        return Err(ProjectError::InvalidRule);
    }
    rules
        .iter()
        .map(|r| {
            if r.pattern.len() > 4096 || r.name.chars().count() > 120 {
                return Err(ProjectError::InvalidRule);
            }
            RegexBuilder::new(&r.pattern)
                .size_limit(1024 * 1024)
                .dfa_size_limit(1024 * 1024)
                .build()
                .map(|regex| (r.kind, regex))
                .map_err(|_| ProjectError::InvalidRule)
        })
        .collect()
}

fn scan_headings(
    source: &Source,
    lines: &[(u32, u32)],
    compiled: &[(RuleKind, Regex)],
    cancel: &CancellationToken,
) -> Result<(Headings, Vec<Volume>), ProjectError> {
    let mut headings = Headings::new();
    let mut volumes = Vec::new();
    for (line, &(start, end)) in lines.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(ProjectError::Cancelled);
        }
        let value = &source.text[start as usize..end as usize];
        let cleaned = value.trim_end().trim_start_matches([' ', '\t', '\u{feff}']);
        if cleaned.is_empty()
            || cleaned.chars().count() > 120
            || cleaned.ends_with(['。', '．', '.'])
        {
            continue;
        }
        if compiled
            .iter()
            .any(|(kind, regex)| matches!(kind, RuleKind::Exclude) && regex.is_match(cleaned))
        {
            continue;
        }
        if compiled
            .iter()
            .any(|(kind, regex)| matches!(kind, RuleKind::Volume) && regex.is_match(cleaned))
        {
            volumes.push(Volume {
                id: format!("{}-v-{line}", source.id),
                source_id: source.id.clone(),
                title: cleaned.to_owned(),
                line: line as u32,
                manual: false,
            });
        } else if compiled
            .iter()
            .any(|(kind, regex)| matches!(kind, RuleKind::Chapter) && regex.is_match(cleaned))
        {
            headings.insert(line as u32, cleaned.to_owned());
        }
        if headings.len() > 10_000 {
            return Err(ProjectError::TooLarge);
        }
    }
    Ok((headings, volumes))
}

fn apply_corrections(
    source: &Source,
    lines: &[(u32, u32)],
    corrections: &[Correction],
    headings: &mut Headings,
) -> Result<(), ProjectError> {
    for c in corrections.iter().filter(|c| c.source_id == source.id) {
        let value = line_text(source, lines, c.line)?;
        if c.include {
            let title = c
                .title
                .clone()
                .unwrap_or_else(|| value.trim().chars().take(120).collect());
            if title.trim().is_empty() {
                return Err(ProjectError::InvalidProject);
            }
            headings.insert(c.line, title);
        } else {
            headings.remove(&c.line);
        }
    }
    Ok(())
}

pub(super) fn issues_for_chapters(source: &Source, chapters: &[Chapter]) -> Vec<ImportIssue> {
    let headings = chapters
        .iter()
        .filter(|chapter| chapter.source_id == source.id)
        .filter_map(|chapter| chapter.heading.map(|line| (line, chapter.title.clone())))
        .collect();
    heading_issues(source, &line_ranges(&source.text), &headings)
}

fn heading_issues(source: &Source, lines: &[(u32, u32)], headings: &Headings) -> Vec<ImportIssue> {
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    let mut last_start = 0;
    let mut previous_number: Option<u32> = None;
    for (&line, title) in headings {
        let start = lines[line as usize].0;
        if let Some(number) = chapter_number(title) {
            if previous_number.is_some_and(|previous| number > previous.saturating_add(1)) {
                issues.push(ImportIssue {
                    source_id: source.id.clone(),
                    line,
                    kind: "numbering_gap".into(),
                });
            }
            previous_number = Some(number);
        } else {
            previous_number = None;
        }
        if !seen.insert(title.clone()) {
            issues.push(ImportIssue {
                source_id: source.id.clone(),
                line,
                kind: "duplicate_heading".into(),
            });
        }
        if start.saturating_sub(last_start) < 128 && last_start != 0 {
            issues.push(ImportIssue {
                source_id: source.id.clone(),
                line,
                kind: "short_chapter".into(),
            });
        }
        if start.saturating_sub(last_start) > 100_000 {
            issues.push(ImportIssue {
                source_id: source.id.clone(),
                line,
                kind: "long_chapter".into(),
            });
        }
        last_start = start;
    }
    if headings.is_empty() {
        issues.push(ImportIssue {
            source_id: source.id.clone(),
            line: 0,
            kind: "no_headings".into(),
        });
    }
    if source.text.len() as u32 - last_start > 100_000 {
        issues.push(ImportIssue {
            source_id: source.id.clone(),
            line: lines.len().saturating_sub(1) as u32,
            kind: "long_chapter".into(),
        });
    }
    issues
}

fn chapter_starts(source: &Source, lines: &[(u32, u32)], headings: &Headings) -> Vec<ChapterStart> {
    // Prefix whitespace belongs to the first chapter. Non-whitespace prefix remains a chapter.
    let mut starts: Vec<ChapterStart> = headings
        .iter()
        .map(|(&line, title)| (lines[line as usize].0, title.clone(), Some(line)))
        .collect();
    if let Some((start, _, _)) = starts.first_mut()
        && *start > 0
        && source.text[..*start as usize]
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
            .is_empty()
    {
        *start = 0;
    }
    if starts.first().is_none_or(|s| s.0 != 0) {
        starts.insert(
            0,
            (
                0,
                if starts.is_empty() {
                    source.filename.trim_end_matches(".txt").to_owned()
                } else {
                    "前置内容".into()
                },
                None,
            ),
        );
    }
    // A boundary on an empty line must not leave an uncovered whitespace range.
    // Removing it joins the range to its predecessor; a leading range joins its successor.
    let mut index = 0;
    while index < starts.len() {
        let start = starts[index].0;
        let end = starts
            .get(index + 1)
            .map(|s| s.0)
            .unwrap_or(source.text.len() as u32);
        if source.text[start as usize..end as usize]
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
            .is_empty()
        {
            if index == 0 && starts.len() > 1 {
                starts[1].0 = start;
            }
            starts.remove(index);
        } else {
            index += 1;
        }
    }
    starts
}

fn assemble_chapters(
    source: &Source,
    starts: &[ChapterStart],
    previous: &[Chapter],
    corrections: &[Correction],
    volumes: &[Volume],
) -> Vec<Chapter> {
    let mut chapters = Vec::new();
    let mut used_ids = HashSet::new();
    for (i, (start, title, heading)) in starts.iter().enumerate() {
        let end = starts
            .get(i + 1)
            .map(|s| s.0)
            .unwrap_or(source.text.len() as u32);
        if source.text[*start as usize..end as usize].trim().is_empty() {
            continue;
        }
        let prior = previous
            .iter()
            .find(|c| c.source_id == source.id && c.start == *start)
            .or_else(|| {
                previous.iter().find(|c| {
                    c.source_id == source.id
                        && c.start <= *start
                        && *start < c.end
                        && !used_ids.contains(&c.id)
                })
            });
        let id = prior
            .map(|c| c.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        used_ids.insert(id.clone());
        let mut predecessor_ids = prior.map(|c| c.predecessor_ids.clone()).unwrap_or_default();
        for old in previous
            .iter()
            .filter(|c| c.source_id == source.id && c.start < end && c.end > *start && c.id != id)
        {
            if !predecessor_ids.contains(&old.id) {
                predecessor_ids.push(old.id.clone());
            }
        }
        predecessor_ids.retain(|previous| previous != &id);
        let volume = heading.and_then(|line| {
            volumes
                .iter()
                .rev()
                .find(|v| v.line <= line)
                .map(|v| v.id.clone())
        });
        let correction = heading.and_then(|line| {
            corrections
                .iter()
                .find(|c| c.source_id == source.id && c.line == line)
        });
        chapters.push(Chapter {
            id,
            source_id: source.id.clone(),
            title: title.clone(),
            start: *start,
            end,
            heading: *heading,
            volume_id: correction.and_then(|c| c.volume_id.clone()).or(volume),
            predecessor_ids,
        });
    }
    chapters
}

#[cfg(test)]
mod tests {
    use super::*;
    fn source(text: &str) -> Source {
        Source {
            id: "s".into(),
            filename: "book.txt".into(),
            encoding: "utf-8".into(),
            raw_sha256: crate::project::hash(text.as_bytes()),
            sha256: crate::project::hash(text.as_bytes()),
            text: text.into(),
        }
    }
    #[test]
    fn mixed_headings_preserve_prefix_unicode_and_line_endings() {
        let s = source("序言正文\r\n第一卷 旅程\r第一章 夜\n正文😀\r\n第二节 雨\n正文\n尾声\n结束");
        let Detection {
            chapters: c,
            volumes: v,
            ..
        } = detect(&s, &builtin(), &[], &[], &CancellationToken::new()).unwrap();
        assert_eq!(c.len(), 4);
        assert_eq!(v.len(), 1);
        assert_eq!(
            c.iter()
                .map(|c| &s.text[c.start as usize..c.end as usize])
                .collect::<String>(),
            s.text
        );
    }
    #[test]
    fn manual_exclusion_survives_redetection_and_identity_is_stable() {
        let s = source("第一章 开始\n正文\n第二章 后续\n正文");
        let token = CancellationToken::new();
        let Detection { chapters: old, .. } = detect(&s, &builtin(), &[], &[], &token).unwrap();
        let correction = Correction {
            source_id: s.id.clone(),
            line: 2,
            include: false,
            title: None,
            volume_id: None,
        };
        let Detection { chapters: new, .. } =
            detect(&s, &builtin(), &[correction], &old, &token).unwrap();
        assert_eq!(new.len(), 1);
        assert_eq!(new[0].id, old[0].id);
        assert_eq!(new[0].end as usize, s.text.len());
        assert!(new[0].predecessor_ids.contains(&old[1].id));
    }
    #[test]
    fn skipped_number_is_reported_without_inventing_a_chapter() {
        let s = source("第九章 夜\n正文\n第十一章 雨\n正文");
        let Detection {
            chapters, issues, ..
        } = detect(&s, &builtin(), &[], &[], &CancellationToken::new()).unwrap();
        assert_eq!(chapters.len(), 2);
        assert!(
            issues
                .iter()
                .any(|i| i.kind == "numbering_gap" && i.line == 2)
        );
    }
    #[test]
    fn bracketed_numbers_do_not_create_a_false_gap() {
        let s = source("第二章 夜\n正文\n【三】海边\n正文\n第四章 归来\n正文");
        let mut rules = builtin();
        rules.push(HeadingRule {
            name: "括号标题".into(),
            pattern: "^【".into(),
            kind: RuleKind::Chapter,
        });
        let result = detect(&s, &rules, &[], &[], &CancellationToken::new()).unwrap();
        assert_eq!(result.chapters.len(), 3);
        assert!(!result.issues.iter().any(|i| i.kind == "numbering_gap"));
    }
    #[test]
    fn unicode_whitespace_and_manual_empty_lines_keep_a_complete_partition() {
        for text in [
            "\u{3000}\n第一章 夜\n正文\n第二章 晨\n正文",
            "\n\n第一章 夜\n正文\n\n第二章 晨\n正文\n\n",
        ] {
            let source = source(text);
            let corrections = vec![Correction {
                source_id: source.id.clone(),
                line: 0,
                include: true,
                title: Some("空白边界".into()),
                volume_id: None,
            }];
            let detected = detect(
                &source,
                &builtin(),
                &corrections,
                &[],
                &CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(detected.chapters.first().unwrap().start, 0);
            assert_eq!(
                detected
                    .chapters
                    .iter()
                    .map(|c| &source.text[c.start as usize..c.end as usize])
                    .collect::<String>(),
                text
            );
            for pair in detected.chapters.windows(2) {
                assert_eq!(pair[0].end, pair[1].start);
            }
        }
    }

    #[test]
    fn builtin_truth_cases_and_duplicate_directory_evidence_are_local() {
        for (text, count) in [
            (
                "序章 开始\n正文\n第一章 夜\n正文\n第二节 晨\n正文\n第三回 归\n正文\n尾声\n结束",
                5,
            ),
            ("Chapter I Night\nbody\nCHAPTER 2 Dawn\nbody", 2),
            ("普通无标题正文\n仍是正文", 1),
            (
                "第一章 夜\n第一章 他说，这是正文。\n正文\n第二章 晨\n正文",
                2,
            ),
        ] {
            let s = source(text);
            let result = detect(&s, &builtin(), &[], &[], &CancellationToken::new()).unwrap();
            assert_eq!(result.chapters.len(), count, "{text}");
            assert_eq!(
                result
                    .chapters
                    .iter()
                    .map(|c| &s.text[c.start as usize..c.end as usize])
                    .collect::<String>(),
                text
            );
        }
        let s = source("目录\n第一章 夜\n第二章 晨\n第一卷 旅程\n第一章 夜\n正文\n第二章 晨\n正文");
        let result = detect(&s, &builtin(), &[], &[], &CancellationToken::new()).unwrap();
        assert!(result.issues.iter().any(|i| i.kind == "duplicate_heading"));
        assert_eq!(result.volumes.len(), 1);
        let mut rules = builtin();
        rules.push(HeadingRule {
            name: "排除目录行".into(),
            pattern: "^第二章".into(),
            kind: RuleKind::Exclude,
        });
        let excluded = detect(&s, &rules, &[], &[], &CancellationToken::new()).unwrap();
        assert!(
            !excluded
                .chapters
                .iter()
                .any(|c| c.title.starts_with("第二章"))
        );
    }

    #[test]
    fn bounded_patterns_candidates_and_long_lines_fail_or_skip_explicitly() {
        let s = source("第一章 夜\n正文");
        for patterns in [
            vec!["^"; 33],
            vec!["(?=章)"],
            vec!["a{1000000}"],
            vec!["x"; 1],
        ] {
            let mut rules: Vec<_> = patterns
                .iter()
                .map(|p| HeadingRule {
                    name: "test".into(),
                    pattern: p.to_string(),
                    kind: RuleKind::Chapter,
                })
                .collect();
            if patterns == vec!["x"] {
                rules[0].pattern = "x".repeat(4097);
            }
            assert!(matches!(
                detect(&s, &rules, &[], &[], &CancellationToken::new()),
                Err(ProjectError::InvalidRule)
            ));
        }
        let many = source(
            &(1..=10001)
                .map(|i| format!("第{i}章 标题\n正文\n"))
                .collect::<String>(),
        );
        assert!(matches!(
            detect(&many, &builtin(), &[], &[], &CancellationToken::new()),
            Err(ProjectError::TooLarge)
        ));
        let long = source(&format!("第一章 {}\n正文", "长".repeat(200000)));
        assert_eq!(
            detect(&long, &builtin(), &[], &[], &CancellationToken::new())
                .unwrap()
                .chapters
                .len(),
            1
        );
    }

    #[test]
    fn invalid_regex_and_cancellation_are_explicit() {
        let s = source("没有统一标题\n正文");
        let mut rules = builtin();
        rules[0].pattern = "(?<=章)".into();
        assert!(matches!(
            detect(&s, &rules, &[], &[], &CancellationToken::new()),
            Err(ProjectError::InvalidRule)
        ));
        let token = CancellationToken::new();
        token.cancel();
        assert!(matches!(
            detect(&s, &builtin(), &[], &[], &token),
            Err(ProjectError::Cancelled)
        ));
    }
}

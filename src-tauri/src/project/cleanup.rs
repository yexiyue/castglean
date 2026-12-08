//! Read-only cleanup suggestions for active chapters and their immutable sources.

use super::{Chapter, ProjectDocument, detection::parse_chapter_number, line_ranges};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct CleanupPreview {
    pub(crate) candidates: Vec<CleanupCandidate>,
    pub(crate) duplicate_numbers: Vec<DuplicateChapterNumber>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CleanupCandidate {
    pub(crate) chapter: Chapter,
    pub(crate) reason: CleanupReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CleanupReason {
    Advertisement,
    DuplicateTitle,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DuplicateChapterNumber {
    pub(crate) number: u32,
    pub(crate) chapters: Vec<Chapter>,
}

#[derive(Clone, Copy)]
struct Evidence<'a> {
    heading: Option<&'a str>,
    has_body: bool,
    protected: bool,
    advertisement: Option<Advertisement<'a>>,
}

#[derive(Clone, Copy)]
enum Advertisement<'a> {
    Promotion,
    ExportHeader(&'a str, &'a str),
}

pub(crate) fn inspect(document: &ProjectDocument) -> CleanupPreview {
    let project = &document.project;
    let chapters = &project.chapters;
    let evidence = chapter_evidence(document);
    let active_ads = chapters
        .iter()
        .zip(&evidence)
        .filter_map(|(chapter, entry)| Some((chapter, entry.as_ref()?.advertisement?)));
    let excluded_ads = project
        .excluded_chapters
        .iter()
        .filter(|candidate| candidate.reason == CleanupReason::Advertisement)
        .filter_map(|candidate| {
            let chapter = &candidate.chapter;
            let source = project
                .sources
                .iter()
                .find(|source| source.id == chapter.source_id)?;
            Some((chapter, chapter_advertisement(chapter, &source.text)?))
        });
    // Confirmed prefixes still corroborate a matching active prefix after partial cleanup.
    let mut export_sources: BTreeMap<_, BTreeSet<_>> = BTreeMap::new();
    for (chapter, advertisement) in active_ads.chain(excluded_ads) {
        if let Advertisement::ExportHeader(attribution, website) = advertisement {
            export_sources
                .entry((attribution, website))
                .or_default()
                .insert(chapter.source_id.as_str());
        }
    }

    let mut candidates = Vec::new();
    let mut numbered: BTreeMap<u32, Vec<&Chapter>> = BTreeMap::new();
    for (index, (chapter, entry)) in chapters.iter().zip(&evidence).enumerate() {
        let Some(entry) = entry else { continue };
        if entry.has_body
            && let Some(number) = numbered_title(&chapter.title)
        {
            numbered.entry(number).or_default().push(chapter);
        }
        if entry.protected {
            continue;
        }

        let reason = match entry.advertisement {
            Some(Advertisement::Promotion) => Some(CleanupReason::Advertisement),
            Some(Advertisement::ExportHeader(attribution, website))
                if export_sources
                    .get(&(attribution, website))
                    .is_some_and(|sources| sources.len() > 1) =>
            {
                Some(CleanupReason::Advertisement)
            }
            _ if !entry.has_body
                && entry.heading.is_some()
                && [index.checked_sub(1), Some(index + 1)]
                    .into_iter()
                    .flatten()
                    .filter_map(|neighbor| {
                        Some((chapters.get(neighbor)?, evidence[neighbor].as_ref()?))
                    })
                    .any(|(other, other_entry)| {
                        other_entry.has_body
                            && chapter.source_id == other.source_id
                            && chapter.volume_id == other.volume_id
                            && (chapter.end == other.start || other.end == chapter.start)
                            && trim(&chapter.title) == trim(&other.title)
                            && entry.heading == other_entry.heading
                    }) =>
            {
                Some(CleanupReason::DuplicateTitle)
            }
            _ => None,
        };
        if let Some(reason) = reason {
            candidates.push(CleanupCandidate {
                chapter: chapter.clone(),
                reason,
            });
        }
    }

    let duplicate_numbers = numbered
        .into_iter()
        .filter(|(_, chapters)| chapters.len() > 1)
        .map(|(number, chapters)| DuplicateChapterNumber {
            number,
            chapters: chapters.into_iter().cloned().collect(),
        })
        .collect();
    CleanupPreview {
        candidates,
        duplicate_numbers,
    }
}

fn chapter_evidence(document: &ProjectDocument) -> Vec<Option<Evidence<'_>>> {
    let project = &document.project;
    let mut evidence = vec![None; project.chapters.len()];
    for source in &project.sources {
        // Heading and correction lines are absolute source coordinates, even with gaps
        // in the active chapter list. Keep one source's line index in memory at a time.
        let lines = line_ranges(&source.text);
        let mut protected: Vec<_> = project
            .corrections
            .iter()
            .filter(|correction| correction.source_id == source.id)
            .map(|correction| correction.line)
            .chain(
                project
                    .volumes
                    .iter()
                    .filter(|volume| volume.manual && volume.source_id == source.id)
                    .map(|volume| volume.line),
            )
            .filter_map(|line| lines.get(line as usize).map(|&(start, _)| start))
            .collect();
        protected.sort_unstable();

        for (index, chapter) in project.chapters.iter().enumerate() {
            if chapter.source_id != source.id {
                continue;
            }
            let start = chapter.start as usize;
            let end = chapter.end as usize;
            let Some(text) = source.text.get(start..end) else {
                continue;
            };
            let (heading, has_body, advertisement) = if let Some(line) = chapter.heading {
                let Some(&(heading_start, heading_end)) = lines.get(line as usize) else {
                    continue;
                };
                let heading_start = heading_start as usize;
                let heading_end = heading_end as usize;
                if heading_start < start || heading_end > end {
                    continue;
                }
                let heading = trim(&source.text[heading_start..heading_end]);
                let has_body = !trim(&source.text[start..heading_start]).is_empty()
                    || !trim(&source.text[heading_end..end]).is_empty();
                (Some(heading), has_body, None)
            } else {
                let advertisement = chapter_advertisement(chapter, &source.text);
                (None, !trim(text).is_empty(), advertisement)
            };
            let first_protected = protected.partition_point(|&offset| offset < chapter.start);
            evidence[index] = Some(Evidence {
                heading,
                has_body,
                protected: protected
                    .get(first_protected)
                    .is_some_and(|&offset| offset < chapter.end),
                advertisement,
            });
        }
    }
    evidence
}

fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

fn normalize_heading(title: &str) -> String {
    trim(title)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .map(|c| match c {
            '！'..='～' => ((c as u32 - 0xfee0) as u8 as char).to_ascii_lowercase(),
            _ => c.to_ascii_lowercase(),
        })
        .collect()
}

pub(crate) fn numbered_title(title: &str) -> Option<u32> {
    let title = normalize_heading(title);
    if let Some(rest) = title.strip_prefix("chapter ") {
        let number = rest
            .split(|c: char| c.is_whitespace() || matches!(c, '.' | ':'))
            .next()?;
        return number.parse().ok().or_else(|| roman_number(number));
    }
    let (number, _) = if let Some(rest) = title.strip_prefix('第') {
        rest.split_once(['章', '节', '回', '话'])?
    } else {
        title.strip_prefix('【')?.split_once('】')?
    };
    parse_chapter_number(number.trim())
}

fn roman_number(original: &str) -> Option<u32> {
    const NUMERALS: [(&str, u32); 13] = [
        ("m", 1000),
        ("cm", 900),
        ("d", 500),
        ("cd", 400),
        ("c", 100),
        ("xc", 90),
        ("l", 50),
        ("xl", 40),
        ("x", 10),
        ("ix", 9),
        ("v", 5),
        ("iv", 4),
        ("i", 1),
    ];
    let mut number = original;
    let mut value = 0;
    for (symbol, amount) in NUMERALS {
        while let Some(rest) = number.strip_prefix(symbol) {
            number = rest;
            value += amount;
        }
    }
    if value == 0 || value > 3999 || !number.is_empty() {
        return None;
    }
    let mut remaining = value;
    let mut canonical = String::new();
    for (symbol, amount) in NUMERALS {
        while remaining >= amount {
            remaining -= amount;
            canonical.push_str(symbol);
        }
    }
    // The first pass consumes a descending sequence of tokens. Require the
    // canonical spelling so ambiguous unchecked tokens do not create warnings.
    (canonical == original).then_some(value)
}

fn chapter_advertisement<'a>(chapter: &Chapter, source: &'a str) -> Option<Advertisement<'a>> {
    const MAX_PREFIX_BYTES: usize = 1024;
    let end = chapter.end as usize;
    if chapter.heading.is_some()
        || chapter.start != 0
        || end >= source.len()
        || end > MAX_PREFIX_BYTES
    {
        return None;
    }
    let lines: Vec<_> = source
        .get(..end)?
        .split(['\r', '\n'])
        .map(trim)
        .filter(|line| !line.is_empty())
        .collect();
    match lines.as_slice() {
        [line] => {
            let (label, address) = line.split_once(['：', ':'])?;
            (matches!(
                label.trim(),
                "广告" | "推广" | "免费下载" | "免费阅读" | "下载地址"
            ) && is_site_address(address.trim()))
            .then_some(Advertisement::Promotion)
        }
        [byline, scope, attribution, website] => {
            // Split exports repeat the attribution and site fields while the chapter
            // range changes. A label/link pair alone could be part of an author note.
            let (book, author) = byline.strip_prefix('《')?.split_once('》')?;
            labeled(author.trim(), "作者")?;
            let scope = labeled(scope, "章节范围")?.strip_suffix('章')?;
            let (first, last) = scope.split_once(['-', '－', '—', '~', '～', '至'])?;
            let attribution = labeled(attribution, "来源")?;
            let website = labeled(website, "网址")?;
            (!book.trim().is_empty()
                && first.trim().parse::<u32>().is_ok()
                && last.trim().parse::<u32>().is_ok()
                && is_site_address(website))
            .then_some(Advertisement::ExportHeader(attribution, website))
        }
        _ => None,
    }
}

fn labeled<'a>(line: &'a str, label: &str) -> Option<&'a str> {
    let (key, value) = line.split_once(['：', ':'])?;
    let value = value.trim();
    (key.trim() == label && !value.is_empty()).then_some(value)
}

fn is_site_address(value: &str) -> bool {
    let address = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"))
        .or_else(|| value.starts_with("www.").then_some(value));
    address.is_some_and(|address| {
        let host = address.split(['/', '?', '#']).next().unwrap_or_default();
        address.bytes().all(|byte| byte.is_ascii_graphic())
            && host.contains('.')
            && host.split('.').all(|label| {
                !label.is_empty()
                    && label
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{Correction, Source, Volume, detection, hash};
    use tokio_util::sync::CancellationToken;

    fn book(sources: &[(&str, &str)]) -> ProjectDocument {
        let mut document = ProjectDocument::new("book".into(), "测试".into(), String::new());
        for (id, text) in sources {
            let sha256 = hash(text.as_bytes());
            let source = Source {
                id: (*id).into(),
                filename: format!("{id}.txt"),
                encoding: "utf-8".into(),
                raw_sha256: sha256.clone(),
                sha256,
                text: (*text).into(),
            };
            let mut detected = detection::detect(
                &source,
                &detection::builtin(),
                &[],
                &[],
                &CancellationToken::new(),
            )
            .unwrap();
            for (index, chapter) in detected.chapters.iter_mut().enumerate() {
                chapter.id = format!("{id}-{index}");
            }
            document.project.sources.push(source);
            document.project.chapters.extend(detected.chapters);
            document.project.volumes.extend(detected.volumes);
        }
        document.validate().unwrap();
        document
    }

    fn candidates(preview: &CleanupPreview) -> Vec<(&str, CleanupReason)> {
        preview
            .candidates
            .iter()
            .map(|candidate| (candidate.chapter.id.as_str(), candidate.reason))
            .collect()
    }

    #[test]
    fn repeated_export_headers_allow_different_chapter_ranges() {
        let document = book(&[
            (
                "a",
                "《测试》 作者：甲\r\n章节范围：1-2章\r\n来源：测试站\r\n网址：http://sample.invalid\r\n\r\n第一章\r\n正文",
            ),
            (
                "b",
                "《测试》 作者：甲\n章节范围：3-4章\n来源：测试站\n网址：http://sample.invalid\n\n第三章\n正文",
            ),
            (
                "c",
                "《测试》 作者：甲\n章节范围：5-6章\n来源：其他站\n网址：http://different.invalid\n第五章\n正文",
            ),
        ]);

        assert_eq!(
            candidates(&inspect(&document)),
            vec![
                ("a-0", CleanupReason::Advertisement),
                ("b-0", CleanupReason::Advertisement),
            ]
        );
    }

    #[test]
    fn confirmed_prefixes_support_the_remaining_candidate_after_partial_cleanup() {
        let texts: Vec<_> = (1..=4)
            .map(|i| {
                format!(
                    "《测试》 作者：甲\n章节范围：{i}-{i}章\n来源：测试站\n网址：http://sample.invalid\n\n第{i}章\n正文"
                )
            })
            .collect();
        let mut document = book(&[
            ("a", &texts[0]),
            ("b", &texts[1]),
            ("c", &texts[2]),
            ("d", &texts[3]),
        ]);
        let preview = inspect(&document);
        assert_eq!(preview.candidates.len(), 4);
        document.project.excluded_chapters = preview.candidates.into_iter().take(3).collect();
        document
            .project
            .chapters
            .retain(|chapter| !matches!(chapter.id.as_str(), "a-0" | "b-0" | "c-0"));
        document.validate().unwrap();

        assert_eq!(
            candidates(&inspect(&document)),
            vec![("d-0", CleanupReason::Advertisement)]
        );

        document.project.corrections.push(Correction {
            source_id: "d".into(),
            line: 0,
            include: false,
            title: None,
            volume_id: None,
        });
        assert!(inspect(&document).candidates.is_empty());
        document.project.corrections.clear();

        // A saved non-advertisement or an advertisement whose source cannot be
        // verified is insufficient to establish repetition.
        document.project.excluded_chapters[0].reason = CleanupReason::DuplicateTitle;
        document.project.excluded_chapters[1].chapter.end = 1;
        document.project.excluded_chapters[2].chapter.source_id = "missing".into();
        assert!(inspect(&document).candidates.is_empty());
    }

    #[test]
    fn promotion_requires_a_short_unheaded_file_prefix() {
        let long = format!(
            "{}\n推广：https://sample.invalid\n第四章\n正文",
            " ".repeat(1024)
        );
        let document = book(&[
            (
                "promotion",
                "免费下载：https://sample.invalid\n第一章\n正文",
            ),
            (
                "preface",
                "作者的话\n感谢阅读\n网址：https://sample.invalid\n第二章\n正文",
            ),
            ("headed", "序章\n推广：https://sample.invalid\n第三章\n正文"),
            ("long", &long),
            ("standalone", "推广：https://sample.invalid"),
        ]);

        assert_eq!(
            candidates(&inspect(&document)),
            vec![("promotion-0", CleanupReason::Advertisement)]
        );
    }

    #[test]
    fn adjacent_empty_duplicates_require_exact_titles_and_a_shared_source() {
        let document = book(&[
            ("a", "第一章：  山路\n第一章: 山路\n正文\n第一章: 山路"),
            ("b", "第二章 小河"),
            ("c", "第二章 小河\n正文"),
        ]);

        assert_eq!(
            candidates(&inspect(&document)),
            vec![("a-2", CleanupReason::DuplicateTitle)]
        );
        assert!(inspect(&document).duplicate_numbers.is_empty());
    }

    #[test]
    fn empty_chapters_need_an_immediate_matching_complete_chapter() {
        let document = book(&[(
            "a",
            "第一章 山路\n第一章 村庄\n正文\n第一章 山路\n正文\n第二章 小河\n第二章 小河",
        )]);

        assert!(inspect(&document).candidates.is_empty());
    }

    #[test]
    fn corrections_and_manual_volume_anchors_protect_candidates() {
        let mut document = book(&[
            ("a", "第一章 山路\n第一章 山路\n正文"),
            ("b", "推广：https://sample.invalid\n第二章\n正文"),
        ]);
        document.project.corrections.push(Correction {
            source_id: "a".into(),
            line: 0,
            include: true,
            title: None,
            volume_id: None,
        });
        document.project.volumes.push(Volume {
            id: "manual".into(),
            source_id: "b".into(),
            title: "卷".into(),
            line: 0,
            manual: true,
        });
        document.validate().unwrap();

        assert!(inspect(&document).candidates.is_empty());
    }

    #[test]
    fn repeated_numbers_keep_bodies_in_directory_order_across_sources() {
        let document = book(&[
            (
                "z",
                "Chapter IV: First title\n正文\n第二章 初次\n正文\n第四章 空章",
            ),
            ("a", "第二章 再次\n正文\n第四章 新标题\n正文"),
        ]);
        let preview = inspect(&document);
        let groups: Vec<_> = preview
            .duplicate_numbers
            .iter()
            .map(|group| {
                let ids: Vec<_> = group
                    .chapters
                    .iter()
                    .map(|chapter| chapter.id.as_str())
                    .collect();
                (group.number, ids)
            })
            .collect();

        assert_eq!(
            groups,
            vec![(2, vec!["z-1", "a-0"]), (4, vec!["z-0", "a-1"])]
        );
        assert!(preview.candidates.is_empty());
    }

    #[test]
    fn chapter_numbers_are_parsed_from_raw_display_titles() {
        assert_eq!(parse_chapter_number("四二九四九六七二九六"), None);
        for (title, number) in [
            ("\u{feff}第 十二　章：山路", 12),
            ("第 １２ 回", 12),
            ("第二〇一章", 201),
            ("第两千零一章", 2001),
            ("【 12 】 山路", 12),
            (" Ｃｈａｐｔｅｒ XII ： The climb ", 12),
            ("Chapter 12 . The climb", 12),
        ] {
            assert_eq!(numbered_title(title), Some(number));
        }
        for title in [
            "第 章",
            "第十",
            "第十二卷",
            "【 】",
            "【12章】",
            "Chapter IIX",
            "序章",
        ] {
            assert_eq!(numbered_title(title), None);
        }
    }

    #[test]
    fn second_scan_only_considers_active_chapters_with_original_offsets() {
        let mut document = book(&[(
            "a",
            "推广：https://sample.invalid\n第一章 山路\n第一章 山路\n正文",
        )]);
        let preview = inspect(&document);
        assert_eq!(
            candidates(&preview),
            vec![
                ("a-0", CleanupReason::Advertisement),
                ("a-1", CleanupReason::DuplicateTitle),
            ]
        );
        document.project.excluded_chapters = preview.candidates;
        document.project.chapters.drain(..2);
        document.validate().unwrap();
        let second = inspect(&document);

        assert!(second.candidates.is_empty());
        assert!(second.duplicate_numbers.is_empty());
    }

    #[test]
    fn persisted_candidate_round_trips_and_rejects_unknown_fields() {
        let document = book(&[("a", "第一章\n第一章\n正文")]);
        let preview = inspect(&document);
        let mut candidate = serde_json::to_value(&preview.candidates[0]).unwrap();
        assert_eq!(candidate["reason"], "duplicate_title");
        let restored: CleanupCandidate = serde_json::from_value(candidate.clone()).unwrap();
        assert_eq!(restored.chapter, preview.candidates[0].chapter);
        assert_eq!(restored.reason, CleanupReason::DuplicateTitle);

        candidate["unexpected"] = true.into();
        assert!(serde_json::from_value::<CleanupCandidate>(candidate).is_err());
    }
}

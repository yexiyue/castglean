//! Bound synthesis units without losing source bytes.
use super::ByteRange;
use crate::tts_routing::policy::is_han;
/// 单元文本上限（字符，含标点）。约 26 s @ 4.6 字/秒，留出预算余量。
pub(super) const MAX_UNIT_CHARS: usize = 120;

fn is_sentence_end(c: char) -> bool {
    matches!(
        c,
        '。' | '！' | '？' | '；' | '…' | '\r' | '\n' | '!' | '?' | ';'
    )
}

fn is_closer(c: char) -> bool {
    matches!(c, '”' | '』' | '」' | '》' | '）' | '"' | ')' | '’')
}

fn safe_text_boundary(left: char, right: char) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric();
    let digit = |c: char| c.is_ascii_digit() || ('０'..='９').contains(&c);
    !((word(left) && word(right))
        || (left.is_ascii_alphabetic() && matches!(right, '\'' | '’' | '-'))
        || (matches!(left, '\'' | '’' | '-') && right.is_ascii_alphabetic())
        || (digit(left) && (digit(right) || ".%％/".contains(right)))
        || (digit(right) && ".-/".contains(left)))
}

/// 句读边界切分：以 `MAX_UNIT_CHARS` 为目标，相邻单元范围连续，拼接等于
/// 整个 segment 范围。优先在句读和安全字符边界切分；不可分的长词可超过目标长度，
/// 由引擎按自身预算处理。整段空白返回单个覆盖范围。
pub(crate) fn split_range(text: &str, range: ByteRange) -> Vec<ByteRange> {
    let Some(slice) = text.get(range.start as usize..range.end as usize) else {
        return vec![range];
    };
    if slice.trim().is_empty() {
        return vec![range];
    }
    // 先标记所有允许的切分点（句末标点及其后引号/括号收尾）。
    let mut allowed: Vec<usize> = Vec::new();
    let mut closable = false;
    for (i, c) in slice.char_indices() {
        // 句末标点开启一个可切点，其后紧跟的收尾引号/括号延续它。
        closable = is_sentence_end(c) || (closable && is_closer(c));
        if closable {
            allowed.push(i + c.len_utf8());
        }
    }
    let mut units: Vec<(usize, usize)> = Vec::new();
    let mut unit_start = 0usize;
    let mut chars = 0usize;
    let mut last_cut = 0usize;
    let mut last_safe = 0usize;
    let mut allowed_from = 0usize;
    for (i, c) in slice.char_indices() {
        chars += 1;
        let char_end = i + c.len_utf8();
        let safe = slice[char_end..]
            .chars()
            .next()
            .is_none_or(|next| safe_text_boundary(c, next));
        if safe {
            last_safe = char_end;
        }
        while allowed_from < allowed.len() && allowed[allowed_from] < char_end {
            allowed_from += 1;
        }
        if allowed_from < allowed.len() && allowed[allowed_from] == char_end {
            if safe {
                last_cut = char_end;
            }
            allowed_from += 1;
        }
        if chars >= MAX_UNIT_CHARS {
            let cut = if last_cut > unit_start {
                last_cut
            } else {
                last_safe
            };
            if cut <= unit_start {
                continue;
            }
            units.push((unit_start, cut));
            unit_start = cut;
            // 回退到句读时，切点之后的字符已经扫描过，仍属于下一单元。
            chars = slice[cut..char_end].chars().count();
            last_cut = 0;
            last_safe = 0;
        }
    }
    if unit_start < slice.len() {
        if let Some((start, end)) = units.last_mut()
            && slice[unit_start..].trim().is_empty()
            && slice[*start..].chars().count() <= MAX_UNIT_CHARS
        {
            // 末尾空白并入上一单元，保持分区精确且不产生空白单元。
            *end = slice.len();
        } else {
            units.push((unit_start, slice.len()));
        }
    }
    units
        .into_iter()
        .map(|(start, end)| ByteRange {
            start: range.start + start as u32,
            end: range.start + end as u32,
        })
        .collect()
}

pub(super) fn narrator_ranges(text: &str, range: ByteRange) -> Vec<ByteRange> {
    // Keep the opening sentence short enough to hear while later units synthesize.
    // The regular splitter still enforces its safe boundaries on both ranges.
    let ByteRange { start, end } = range;
    if let Some(chapter) = text.get(start as usize..end as usize) {
        let mut seen = 0;
        for (offset, c) in chapter.char_indices() {
            if !c.is_whitespace() {
                seen += 1;
            }
            if seen < 4 || !is_sentence_end(c) {
                continue;
            }
            let after = offset + c.len_utf8();
            let tail = &chapter[after..];
            let remaining = tail.trim_start_matches(|c: char| is_closer(c) || c.is_whitespace());
            if !remaining.is_empty() {
                let cut = end - remaining.len() as u32;
                return vec![ByteRange { start, end: cut }, ByteRange { start: cut, end }];
            }
            break;
        }
    }
    vec![range]
}

use crate::generation::GenerationReport;

pub(in crate::chapter_audio) struct Predictions<'a> {
    cache: &'a std::path::Path,
    calls: Vec<(u32, bool)>,
}

/// Attribute a prediction once, to the unit containing its input start.
/// Grouping may combine adjacent sentences or discard a candidate boundary.
pub(in crate::chapter_audio) fn planned_ranges(
    text: &str,
    span: ByteRange,
    cache: Option<&std::path::Path>,
    limit: Option<usize>,
) -> Vec<(ByteRange, GenerationReport)> {
    let mut predictions = cache.map(|cache| Predictions {
        cache,
        calls: vec![],
    });
    let parts = match limit {
        Some(limit) => continuous_ranges(text, span, predictions.as_mut(), limit),
        None => speech_ranges(text, span, predictions.as_mut()),
    };
    let mut calls = predictions.into_iter().flat_map(|p| p.calls).peekable();
    parts
        .into_iter()
        .map(|part| {
            let mut report = GenerationReport {
                rules_only: cache.is_none(),
                ..Default::default()
            };
            while let Some((_, predicted)) = calls.next_if(|(start, _)| *start < part.end) {
                if predicted {
                    report.wetts += 1;
                } else {
                    report.fallback += 1;
                }
            }
            (part, report)
        })
        .collect()
}

/// Keep the chapter, role and opening-sentence limits imposed by the caller.
/// Only Chinese long spans need the phonetic boundary predictor.
pub(in crate::chapter_audio) fn speech_ranges(
    text: &str,
    range: ByteRange,
    mut cache: Option<&mut Predictions<'_>>,
) -> Vec<ByteRange> {
    let Some(slice) = text.get(range.start as usize..range.end as usize) else {
        return vec![range];
    };
    if !slice.contains(is_han) {
        return split_range(text, range);
    }
    let mut result = Vec::new();
    let mut from = 0;
    let mut closing = false;
    for (pos, c) in slice.char_indices() {
        if closing && !is_closer(c) && !is_sentence_end(c) && !c.is_whitespace() {
            push_sentence(
                &slice[from..pos],
                range.start + from as u32,
                cache.as_deref_mut(),
                &mut result,
            );
            from = pos;
            closing = false;
        }
        closing |= is_sentence_end(c) && !slice[from..pos].trim().is_empty();
    }
    push_sentence(
        &slice[from..],
        range.start + from as u32,
        cache,
        &mut result,
    );
    result
}

fn push_sentence(
    sentence: &str,
    base: u32,
    cache: Option<&mut Predictions<'_>>,
    result: &mut Vec<ByteRange>,
) {
    let end = base + sentence.len() as u32;
    if sentence.trim_end().chars().count() <= 45 {
        result.push(ByteRange { start: base, end });
        return;
    }
    let mut start = base;
    for offset in cuts(sentence, |s| {
        let Some(p) = cache else { return vec![] };
        let mut levels = crate::prosody::boundaries(p.cache, s);
        levels.retain(|&(end,level)| {
            if !matches!(level,2|3) || !s.is_char_boundary(end) {return false;}
            let mut left = s[..end].chars().rev();
            matches!((left.next(),s[end..].chars().next()), (Some(l),Some(r)) if allowed_cut(l,r,left.next()))
        });
        let useful = !levels.is_empty();
        p.calls.push((base, useful));
        levels
    }) {
        let cut = base + offset as u32;
        result.push(ByteRange { start, end: cut });
        start = cut;
    }
    result.push(ByteRange { start, end });
}

fn allowed_cut(left: char, right: char, previous: Option<char>) -> bool {
    !(!safe_text_boundary(left, right)
        || is_closer(right)
        || is_sentence_end(right)
        || matches!(right, '，' | ',' | '、' | '：' | ':')
        || matches!(left, '“' | '「' | '『' | '（' | '《')
        || (left == ','
            && right.is_ascii_digit()
            && previous.is_some_and(|ch| ch.is_ascii_digit())))
}

/// Prefer usable prosody boundaries and keep the punctuation costs on fallback.
/// A high penalty on arbitrary cuts keeps an intact phrase whenever possible.
fn cuts(sentence: &str, predict: impl FnOnce(&str) -> Vec<(usize, u8)>) -> Vec<usize> {
    let body = sentence.trim_end();
    let chars: Vec<_> = body.char_indices().collect();
    let mut levels = vec![0u8; body.len() + 1];
    if body.contains(is_han) {
        for (offset, level) in predict(body) {
            if offset < body.len() && body.is_char_boundary(offset) {
                levels[offset] = level;
            }
        }
    }
    let predicted = levels.iter().any(|&level| matches!(level, 2 | 3));
    // Each item holds the character count, source byte end, cost and predecessor.
    let mut states = vec![(0, 0, 0, 0)];
    for (i, &(byte, left)) in chars.iter().enumerate() {
        let end = byte + left.len_utf8();
        let penalty = if let Some(&(_, right)) = chars.get(i + 1) {
            if !allowed_cut(left, right, i.checked_sub(1).map(|prev| chars[prev].1)) {
                continue;
            }
            match left {
                _ if levels[end] == 3 => 0,
                _ if levels[end] == 2 => 10,
                '，' | ',' | '：' | ':' => {
                    if predicted {
                        12
                    } else {
                        0
                    }
                }
                '、' => 28,
                _ if left.is_whitespace() => 50,
                _ => 110,
            }
        } else {
            0
        };
        let n = i + 1;
        let mut best = (usize::MAX, 0);
        for (j, &(previous, _, cost, _)) in states.iter().enumerate().rev() {
            let len = n - previous;
            if len > MAX_UNIT_CHARS && j + 1 != states.len() {
                break;
            }
            let score = cost
                + penalty
                + 34usize.abs_diff(len)
                + len.saturating_sub(45) * 6
                + 12usize.saturating_sub(len) * 8;
            best = best.min((score, j));
        }
        states.push((n, end, best.0, best.1));
    }
    let mut index = states.last().map_or(0, |state| state.3);
    let mut offsets = Vec::new();
    while index != 0 {
        offsets.push(states[index].1);
        index = states[index].3;
    }
    offsets.reverse();
    offsets
}

/// Group adjacent candidate ranges without crossing paragraph or assignment
/// boundaries. A single model request pays a startup and prosody reset cost.
pub(in crate::chapter_audio) fn continuous_ranges(
    text: &str,
    range: ByteRange,
    cache: Option<&mut Predictions<'_>>,
    limit: usize,
) -> Vec<ByteRange> {
    let Some(body) = text.get(range.start as usize..range.end as usize) else {
        return vec![range];
    };
    if !body.contains(is_han) {
        return split_range(text, range);
    }
    if !body.trim().contains(['\n', '\r']) && body.trim().chars().count() <= limit {
        return vec![range];
    }
    let pieces = speech_ranges(text, range, cache);
    let mut states = vec![(0usize, 0usize)];
    for (i, piece) in pieces.iter().enumerate() {
        let mut best = (usize::MAX, 0);
        let mut size = 0;
        for j in (0..=i).rev() {
            let part = &text[pieces[j].start as usize..pieces[j].end as usize];
            if j < i && part.contains(['\n', '\r']) {
                break;
            }
            size += part.chars().count();
            if size > limit && j < i {
                break;
            }
            let tail = text[pieces[j].start as usize..piece.end as usize]
                .trim_end()
                .trim_end_matches(is_closer);
            let mid_clause = i + 1 < pieces.len() && !tail.ends_with(is_sentence_end);
            let cost = states[j].0
                + 100
                + limit.saturating_sub(size).pow(2) / 40
                + usize::from(mid_clause) * 34;
            best = best.min((cost, j));
        }
        states.push(best);
    }
    let mut out = Vec::new();
    let mut end = pieces.len();
    while end > 0 {
        let start = states[end].1;
        out.push(ByteRange {
            start: pieces[start].start,
            end: pieces[end - 1].end,
        });
        end = start;
    }
    out.reverse();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::narration::unit_budget as budget;
    #[test]
    fn continuous_groups_without_resetting_at_each_sentence() {
        let body = format!(
            "{}，{}。{}。",
            "甲".repeat(32),
            "乙".repeat(44),
            "丙".repeat(15)
        );
        let range = ByteRange {
            start: 0,
            end: body.len() as u32,
        };
        for backend in ["qwen", "voxcpm"] {
            assert_eq!(
                continuous_ranges(&body, range.clone(), None, budget(backend, "x").unwrap()),
                vec![range.clone()]
            );
        }
        let nano = continuous_ranges(
            &body,
            range.clone(),
            None,
            budget("moss", "nano-candle").unwrap(),
        );
        assert_eq!(nano.len(), 2);
        assert_eq!(nano[0].end, nano[1].start);
        assert_eq!(nano[1].end, range.end);
        let lines = "甲。\n乙。";
        assert_eq!(
            continuous_ranges(
                lines,
                ByteRange {
                    start: 0,
                    end: lines.len() as u32
                },
                None,
                96
            )
            .len(),
            2
        );
    }
    #[test]
    fn extended_budgets_cover_text_once_and_keep_paragraphs_separate() {
        let text = format!(
            "{}。{}。\n{}。",
            "甲".repeat(32),
            "乙".repeat(32),
            "丙".repeat(60)
        );
        for (backend, model) in [
            ("kokoro", "1.1-zh-g2pw"),
            ("moss", "realtime-1.7b"),
            ("omnivoice", "0.6b"),
            ("indextts", "2.5"),
            ("cosyvoice3", "0.5b"),
        ] {
            let limit = budget(backend, model).unwrap();
            let units = continuous_ranges(
                &text,
                ByteRange {
                    start: 0,
                    end: text.len() as u32,
                },
                None,
                limit,
            );
            assert_eq!(units.len(), 2);
            let parts: Vec<_> = units
                .iter()
                .map(|r| &text[r.start as usize..r.end as usize])
                .collect();
            assert!(parts[0].ends_with('\n'));
            assert!(parts.iter().all(|p| p.chars().count() <= limit));
            assert_eq!(parts.concat(), text);
        }
        assert!(budget("moss", "unknown").is_none());
    }
    #[test]
    fn prosody_can_move_a_comma_break_but_cannot_split_a_number() {
        let sentence = format!("{}，{}。", "一".repeat(24), "二".repeat(35));
        assert_eq!(cuts(&sentence, |_| vec![]), vec![25 * 3]);
        assert_eq!(cuts(&sentence, |_| vec![(30 * 3, 3)]), vec![30 * 3]);
        assert!(!allowed_cut('1', '2', None));
    }
    #[test]
    fn rules_keep_natural_commas_without_predictions() {
        let text = format!(
            "{}，{}，{}。",
            "甲".repeat(24),
            "乙".repeat(5),
            "丙".repeat(30)
        );
        let plain = cuts(&text, |_| vec![]);

        assert_eq!(plain, vec![31 * 3]);
        let ascii = text.replace('，', ",");
        assert_eq!(cuts(&ascii, |_| vec![]), vec![29 * 3 + 2]);
    }
    #[test]
    fn audition_b_keeps_a_balanced_pair_across_many_commas() {
        let text = [12, 10, 6, 5, 13, 10, 12, 10]
            .into_iter()
            .map(|n| format!("{}，", "字".repeat(n - 1)))
            .collect::<String>();
        assert_eq!(cuts(&text, |_| vec![]), vec![33 * 3]);
    }

    #[test]
    fn missing_wetts_preserves_ranges_and_reports_fallback_once() {
        let text = "雨".repeat(100);
        let span = ByteRange {
            start: 0,
            end: text.len() as u32,
        };
        let assisted = planned_ranges(
            &text,
            span.clone(),
            Some(std::path::Path::new("")),
            Some(62),
        );
        let rules = planned_ranges(&text, span, None, Some(62));
        assert_eq!(
            assisted.iter().map(|p| &p.0).collect::<Vec<_>>(),
            rules.iter().map(|p| &p.0).collect::<Vec<_>>()
        );
        assert_eq!(assisted.iter().map(|p| p.1.fallback).sum::<u32>(), 1);
        assert!(rules.iter().all(|p| p.1.rules_only && p.1.fallback == 0));
    }

    #[test]
    fn no_punctuation_still_uses_predicted_utf8_boundary() {
        let text = "雨".repeat(56);
        assert_eq!(cuts(&text, |_| vec![(25 * 3, 3)]), vec![25 * 3]);
    }
    #[test]
    fn rules_preserve_literals_quotes_and_absolute_ranges() {
        let body = format!(
            "“{}，{}。”\n{}。",
            "甲".repeat(24),
            "乙".repeat(23),
            "丙".repeat(17)
        );
        let text = format!("序{body}后");
        let units = speech_ranges(
            &text,
            ByteRange {
                start: 3,
                end: 3 + body.len() as u32,
            },
            None,
        );
        let parts: Vec<_> = units
            .iter()
            .map(|r| &text[r.start as usize..r.end as usize])
            .collect();
        assert_eq!(parts.concat(), body);
        assert!(parts.iter().all(|x| x.chars().count() <= MAX_UNIT_CHARS));
        assert!(parts[0].ends_with('，'));
        assert!(parts[1].ends_with("。”\n"));
        for token in ["S600", "1,200.50%", "２０２６/１２/０１", "hello-world"] {
            let s = format!("{}{token}{}。", "字".repeat(39), "乙".repeat(22));
            let offsets = cuts(&s, |_| vec![]);
            let i = s.find(token).unwrap();
            assert!(!offsets.iter().any(|&j| i < j && j < i + token.len()));
        }
    }
}

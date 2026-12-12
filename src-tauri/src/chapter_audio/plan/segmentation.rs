//! Bound synthesis units without losing source bytes.
use super::ByteRange;
/// 单元文本上限（字符，含标点）。约 26 s @ 4.6 字/秒，留出预算余量。
pub(super) const MAX_UNIT_CHARS: usize = 120;

fn is_sentence_end(c: char) -> bool {
    matches!(c, '。' | '！' | '？' | '；' | '…' | '\n' | '!' | '?' | ';')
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

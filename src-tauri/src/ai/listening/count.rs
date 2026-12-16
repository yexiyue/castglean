//! Resolve a production range from the user message before admitting a batch.

fn chapter_number(number: &str) -> Option<u32> {
    let digit = |s: &str| {
        ["一", "二", "三", "四", "五", "六", "七", "八", "九"]
            .iter()
            .position(|&digit| digit == s)
            .map(|index| index as u32 + 1)
    };
    number.parse().ok().or_else(|| digit(number)).or_else(|| {
        if number == "两" {
            return Some(2);
        }
        let (tens, ones) = number.split_once('十')?;
        Some(
            (if tens.is_empty() { 1 } else { digit(tens)? }) * 10
                + if ones.is_empty() { 0 } else { digit(ones)? },
        )
    })
}

fn english_number(raw: &str) -> Option<u32> {
    const SMALL: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: [&str; 8] = [
        "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
    ];
    let word = raw.to_ascii_lowercase();
    if let Some(n) = SMALL.iter().position(|n| *n == word) {
        return Some(n as u32);
    }
    let mut words = word
        .split(|c: char| c == '-' || c.is_whitespace())
        .filter(|part| !part.is_empty());
    let first = words.next()?;
    let tens = TENS.iter().position(|n| *n == first)? as u32 + 2;
    let ones = match words.next() {
        Some(last) => SMALL[1..10].iter().position(|n| *n == last)? as u32 + 1,
        None => 0,
    };
    words.next().is_none().then_some(tens * 10 + ones)
}

/// The model selects an action. Only the user's message supplies its range.
pub(crate) fn tool_chapter_count(message: &str, proposed: Option<u32>) -> Result<Option<u32>, ()> {
    use regex::Regex;
    use std::sync::LazyLock;
    static COUNT: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
        Regex::new(
            r"(?ix)
        ([0-9一二两三四五六七八九十百千万零〇几多少]+) \s*章
        | \b ( [0-9]+ | (?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)
                (?:[-\s]+(?:one|two|three|four|five|six|seven|eight|nine))? | [a-z]+ )
          \s+ chapters?\b
    ",
        )
    });
    static PLURAL: LazyLock<Result<Regex, regex::Error>> =
        LazyLock::new(|| Regex::new(r"(?i)\bchapters\b"));
    static CURRENT: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:本|这|这一|当前(?:这一?)?)章|\b(?:this|current|selected) chapter\b")
    });
    static APPROXIMATE: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
        Regex::new(
            r"(?i)大概|大约|差不多|至少|最多|至多|不少于|不超过|\b(about|around|approximately|at (least|most)|more than|less than|or (more|less|so))\b",
        )
    });
    static NEGATED_PLAYBACK: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(不要|别|不用|不必|停止|取消)\s*(先\s*)?(播放|朗读|读|听)|\b(do not|don['’]t|never|stop)\s+(play|listen|read)(ing)?\b",
        )
    });
    if NEGATED_PLAYBACK.as_ref().map_err(|_| ())?.is_match(message) {
        return Err(());
    }
    let plural = PLURAL.as_ref().map_err(|_| ())?;
    // “这一章” and “this chapter” identify the starting chapter in a range.
    let mut quantities = COUNT
        .as_ref()
        .map_err(|_| ())?
        .captures_iter(message)
        .filter(|capture| {
            let Some(quantity) = capture.get(0) else {
                return false;
            };
            if capture.get(1).is_some_and(|n| n.as_str() == "一")
                && message[..quantity.start()].ends_with('这')
            {
                return false;
            }
            !(capture.get(2).is_some_and(|raw| {
                ["this", "the", "current", "selected"]
                    .iter()
                    .any(|word| raw.as_str().eq_ignore_ascii_case(word))
            }) && !plural.is_match(quantity.as_str()))
        });
    let Some(capture) = quantities.next() else {
        if plural.is_match(message) {
            return Err(());
        }
        return match proposed {
            None => Ok(None),
            Some(1) if CURRENT.as_ref().map_err(|_| ())?.is_match(message) => Ok(Some(1)),
            _ => Err(()),
        };
    };
    let quantity = capture.get(0).ok_or(())?;
    let raw = capture
        .get(1)
        .or_else(|| capture.get(2))
        .ok_or(())?
        .as_str();
    let prefix = message[..quantity.start()].trim_end().to_ascii_lowercase();
    let suffix = message[quantity.end()..].trim_start();
    let mut before = prefix.split_whitespace().rev();
    let previous = before.next();
    let range_to = previous == Some("to")
        && before
            .next()
            .is_some_and(|n| n.parse::<u32>().is_ok() || english_number(n).is_some());
    if quantities.next().is_some()
        || APPROXIMATE.as_ref().map_err(|_| ())?.is_match(message)
        || range_to
        || matches!(previous, Some("or" | "and" | "hundred" | "thousand"))
        || prefix.ends_with(['第', '到', '至', '-', '–', '.', '~', '约', '或', '、'])
        || suffix.starts_with("左右")
        || suffix.starts_with("上下")
    {
        return Err(());
    }
    let count = chapter_number(raw)
        .or_else(|| english_number(raw))
        .filter(|n| *n > 0)
        .ok_or(())?;
    Ok(Some(count))
}

#[cfg(test)]
mod count_tests {
    use super::*;
    #[test]
    fn ground_batch_size_in_the_user_message() {
        assert_eq!(
            tool_chapter_count("从本章连续听十二章。", Some(12)),
            Ok(Some(12))
        );
        assert_eq!(
            tool_chapter_count("把接下来五章读给我听", Some(4)),
            Ok(Some(5))
        );
        assert_eq!(
            tool_chapter_count("Play the next three chapters", None),
            Ok(Some(3))
        );
        assert_eq!(
            tool_chapter_count("Listen to three chapters", Some(4)),
            Ok(Some(3))
        );
        assert_eq!(
            tool_chapter_count("play twenty-three chapters", None),
            Ok(Some(23))
        );
        assert_eq!(tool_chapter_count("Play this chapter", None), Ok(None));
        for message in [
            "自动配好音色，直接用多角色朗读当前这一章，只听本章。",
            "我想听这章的多角色版",
            "Play the current chapter with character voices",
        ] {
            assert_eq!(tool_chapter_count(message, Some(1)), Ok(Some(1)));
            assert_eq!(tool_chapter_count(message, Some(3)), Err(()));
        }
        assert_eq!(tool_chapter_count("分析归属", Some(1)), Err(()));
        assert_eq!(tool_chapter_count("不要播放本章", Some(1)), Err(()));
        for message in [
            "请从当前这一章起，把接下来三章连续读给我听。",
            "From this chapter, play the next three chapters.",
        ] {
            assert_eq!(
                tool_chapter_count(message, Some(4)),
                Ok(Some(3)),
                "{message}"
            );
        }
        for message in [
            "连续听几章",
            "先不要播放这章",
            "别读三章",
            "Don’t play three chapters",
            "Do not read this chapter",
            "读三章左右",
            "至少读两章",
            "大概听三章",
            "play three chapters or so",
            "听3、5章",
            "play two to three chapters",
            "read a few chapters",
            "read at least three chapters",
        ] {
            assert_eq!(tool_chapter_count(message, None), Err(()), "{message}");
            assert_eq!(tool_chapter_count(message, Some(3)), Err(()), "{message}");
        }
        assert_eq!(tool_chapter_count("听第3章到第5章", Some(5)), Err(()));
        assert_eq!(tool_chapter_count("我想听这章的多角色版", Some(8)), Err(()));
        assert_eq!(tool_chapter_count("我想听这章的多角色版", None), Ok(None));
    }
}

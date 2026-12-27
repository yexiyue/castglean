//! Two-tier voice description generation: deterministic template plus optional LLM polish.
use super::{DescriptionSource, GeneratedVoiceDescription};
use crate::voices::{
    VoiceGender,
    analysis::{AgeBand, MATURE_HINT, VoiceAnalysis, YOUNG_HINT},
};
use rig_core::completion::CompletionRequest;
use std::{sync::Arc, time::Duration};

const LLM_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_DESCRIPTION_BYTES: usize = 16_384;

fn is_chinese(locale: &str) -> bool {
    let normalized = locale.trim().to_ascii_lowercase();
    normalized.is_empty() || normalized.starts_with("zh")
}

fn pitch_label_zh(analysis: VoiceAnalysis) -> Option<&'static str> {
    match analysis.gender {
        Some(VoiceGender::Male) if analysis.hz < 95 => Some("低音"),
        Some(VoiceGender::Male) if analysis.hz > 145 => Some("高音"),
        Some(VoiceGender::Female) if analysis.hz < 190 => Some("低音"),
        Some(VoiceGender::Female) if analysis.hz > 240 => Some("高音"),
        Some(_) => Some("中音"),
        None => None,
    }
}

fn pitch_label_en(analysis: VoiceAnalysis) -> Option<&'static str> {
    match analysis.gender {
        Some(VoiceGender::Male) if analysis.hz < 95 => Some("low-pitched"),
        Some(VoiceGender::Male) if analysis.hz > 145 => Some("high-pitched"),
        Some(VoiceGender::Female) if analysis.hz < 190 => Some("low-pitched"),
        Some(VoiceGender::Female) if analysis.hz > 240 => Some("high-pitched"),
        Some(_) => Some("mid-pitched"),
        None => None,
    }
}

fn age_word_zh(band: AgeBand, gender: Option<VoiceGender>) -> &'static str {
    match band {
        AgeBand::Teens => match gender {
            Some(VoiceGender::Female) => "少女",
            _ => "少年",
        },
        AgeBand::Twenties | AgeBand::Thirties => "青年",
        AgeBand::Forties | AgeBand::Fifties => "中年",
        AgeBand::Sixties | AgeBand::Older => "老年",
    }
}

fn age_range_str(band: AgeBand) -> &'static str {
    match band {
        AgeBand::Teens => "10–19",
        AgeBand::Twenties => "20–29",
        AgeBand::Thirties => "30–39",
        AgeBand::Forties => "40–49",
        AgeBand::Fifties => "50–59",
        AgeBand::Sixties => "60–69",
        AgeBand::Older => "70+",
    }
}

fn female_ecapa_hint(analysis: VoiceAnalysis) -> Option<&'static str> {
    // Mirror voices::analysis::VoiceAnalysis::hint: only use female ECAPA direction.
    match (analysis.gender, analysis.ecapa_v1) {
        (Some(VoiceGender::Female), Some([_, score])) if score >= 20 => Some(YOUNG_HINT),
        (Some(VoiceGender::Female), Some([_, score])) if score <= -20 => Some(MATURE_HINT),
        _ => None,
    }
}

fn normalized_traits(traits: &[String]) -> Vec<String> {
    let mut result = Vec::new();
    for item in traits {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !result.iter().any(|existing: &String| existing == trimmed) {
            result.push(trimmed.to_owned());
        }
    }
    result
}

pub(crate) fn template_description(
    analysis: VoiceAnalysis,
    traits: &[String],
    locale: &str,
) -> String {
    let clean_traits = normalized_traits(traits);
    if is_chinese(locale) {
        template_zh(analysis, &clean_traits)
    } else {
        template_en(analysis, &clean_traits)
    }
}

fn template_zh(analysis: VoiceAnalysis, traits: &[String]) -> String {
    let mut parts: Vec<String> = Vec::new();

    match (analysis.band, analysis.gender) {
        (Some(band), Some(gender)) => {
            let age = age_word_zh(band, Some(gender));
            let gender_word = match gender {
                VoiceGender::Male => "男声",
                VoiceGender::Female => "女声",
            };
            parts.push(format!(
                "{age}{gender_word}（听感约 {} 岁）",
                age_range_str(band)
            ));
        }
        (None, Some(gender)) => {
            parts.push(match gender {
                VoiceGender::Male => "男声".to_owned(),
                VoiceGender::Female => "女声".to_owned(),
            });
        }
        (Some(band), None) => {
            parts.push(format!(
                "{}声线（听感约 {} 岁）",
                age_word_zh(band, None),
                age_range_str(band)
            ));
        }
        (None, None) => {}
    }

    if let Some(pitch) = pitch_label_zh(analysis) {
        parts.push(pitch.to_owned());
    } else {
        parts.push(format!("基频约 {} Hz", analysis.hz));
    }

    let movement = match analysis.span {
        0..=7 => "语调平稳",
        11.. => "语调起伏明显",
        _ => "语调起伏适中",
    };
    parts.push(movement.to_owned());

    let balance = if analysis.balance <= -20 {
        "高频较少、听感偏厚实"
    } else if analysis.balance >= -14 {
        "高频较多、听感偏明亮"
    } else {
        "高频适中"
    };
    parts.push(balance.to_owned());

    if let Some(direction) = female_ecapa_hint(analysis) {
        parts.push(direction.to_owned());
    }

    for item in traits {
        if !parts.iter().any(|part| part.contains(item.as_str())) {
            parts.push(item.clone());
        }
    }

    format!("{}。", parts.join("，"))
}

fn template_en(analysis: VoiceAnalysis, traits: &[String]) -> String {
    let mut parts: Vec<String> = Vec::new();

    let gender_word = match analysis.gender {
        Some(VoiceGender::Male) => Some("male voice"),
        Some(VoiceGender::Female) => Some("female voice"),
        None => None,
    };
    let pitch = pitch_label_en(analysis);

    match (pitch, gender_word, analysis.band) {
        (Some(p), Some(g), Some(band)) => {
            parts.push(format!("A {p} {g} sounding around {}", age_range_str(band)));
        }
        (Some(p), Some(g), None) => {
            parts.push(format!("A {p} {g}"));
        }
        (None, None, Some(band)) => {
            parts.push(format!(
                "A voice sounding around {} ({} Hz fundamental)",
                age_range_str(band),
                analysis.hz
            ));
        }
        _ => {
            parts.push(format!("Voice around {} Hz fundamental", analysis.hz));
        }
    }

    let movement = match analysis.span {
        0..=7 => "steady intonation",
        11.. => "expressive pitch variation",
        _ => "moderate pitch variation",
    };
    parts.push(movement.to_owned());

    let balance = if analysis.balance <= -20 {
        "warmer low-leaning timbre"
    } else if analysis.balance >= -14 {
        "brighter high-frequency presence"
    } else {
        "balanced spectral tone"
    };
    parts.push(balance.to_owned());

    if let Some(direction) = female_ecapa_hint(analysis) {
        parts.push(if direction == YOUNG_HINT {
            "youthful vocal color".to_owned()
        } else {
            "mature vocal color".to_owned()
        });
    }

    for item in traits {
        if !parts.iter().any(|part| part.contains(item.as_str())) {
            parts.push(item.clone());
        }
    }

    format!("{}.", parts.join(", "))
}

fn build_prompt(
    analysis: VoiceAnalysis,
    traits: &[String],
    transcript: Option<&str>,
    locale: &str,
) -> String {
    let mut facts = Vec::new();
    if let Some(gender) = analysis.gender {
        facts.push(format!(
            "Estimated gender: {}",
            match gender {
                VoiceGender::Male => "male",
                VoiceGender::Female => "female",
            }
        ));
    }
    if let Some(band) = analysis.band {
        facts.push(format!("Perceived age band: {}", age_range_str(band)));
    }
    if let Some(pitch) = pitch_label_zh(analysis) {
        facts.push(format!("Pitch band: {pitch} ({} Hz)", analysis.hz));
    } else {
        facts.push(format!("Fundamental frequency: {} Hz", analysis.hz));
    }
    let span_desc = match analysis.span {
        0..=7 => "steady intonation",
        11.. => "wide pitch variation",
        _ => "moderate pitch variation",
    };
    facts.push(format!(
        "Intonation span: {span_desc} ({} st)",
        analysis.span
    ));
    let balance_desc = if analysis.balance <= -20 {
        "low-leaning / warmer (less high frequency)"
    } else if analysis.balance >= -14 {
        "brighter (more high frequency)"
    } else {
        "balanced spectral energy"
    };
    facts.push(format!(
        "Spectral balance: {balance_desc} ({} dB)",
        analysis.balance
    ));
    // The local template can use richer cues. The provider receives neither
    // the embedding-derived cue nor any free-form edits to the description.
    const TRAITS: [&str; 12] = [
        "温暖柔和",
        "低沉浑厚",
        "清亮通透",
        "沉稳克制",
        "轻快活泼",
        "语速舒缓",
        "Warm and soft",
        "Deep and resonant",
        "Bright and clear",
        "Calm and restrained",
        "Lively and upbeat",
        "Unhurried pace",
    ];
    let clean_traits = TRAITS
        .into_iter()
        .filter(|label| traits.iter().any(|item| item.trim() == *label))
        .collect::<Vec<_>>();
    if !clean_traits.is_empty() {
        facts.push(format!("User-selected traits: {}", clean_traits.join(", ")));
    }
    if let Some(text) = transcript.map(str::trim).filter(|t| !t.is_empty()) {
        let snippet: String = text.chars().take(120).collect();
        facts.push(format!(
            "Reference speech transcript (for speaking-style context only, DO NOT repeat or summarize this text): {snippet}"
        ));
    }

    if is_chinese(locale) {
        format!(
            "你是有声书音色库整理助手。请严格根据以下本地声学测量与可选特征，用简体中文写 1 到 2 句简洁、自然、克制的声音描述（25 到 65 字以内），便于用户管理音色与角色选角。\n\
规则：\n\
1. 只使用下面给出的客观测量与用户已选特征，严禁凭空编造未测出的属性（例如方言口音、职业身份、沙哑/气声等未给出的音质）。\n\
2. 如果提供了性别与年龄段，请保留对应称呼（如青年男声、中年女声、少女等）以及音高档位（低音/中音/高音）。\n\
3. 绝对不要复述、引用或概括参考音频的转写台词内容。\n\
4. 只输出最终描述正文，不要加引号、项目符号、Markdown 或「声音描述：」等前缀。\n\n\
测量结果：\n- {}",
            facts.join("\n- ")
        )
    } else {
        format!(
            "You are an audiobook voice catalog assistant. Write 1 to 2 concise, natural, grounded sentences in English (under 40 words) describing this voice for library cataloging and character casting, strictly based on the local measurements and user-selected traits below.\n\
Rules:\n\
1. Only use the provided measurements and user-selected traits. Do NOT invent unmeasured qualities (such as accent, dialect, profession, raspiness, or persona).\n\
2. Preserve any provided gender, perceived age band, and pitch level.\n\
3. NEVER repeat, quote, or summarize the reference speech transcript.\n\
4. Output plain text only—no quotes, bullets, Markdown, or prefixes.\n\n\
Measurements:\n- {}",
            facts.join("\n- ")
        )
    }
}

pub(crate) fn sanitize_llm_output(raw: &str) -> Option<String> {
    let collapsed = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("```"))
        .collect::<Vec<_>>()
        .join(" ");
    let mut text = collapsed.trim();
    for prefix in [
        "声音描述：",
        "声音描述:",
        "音色描述：",
        "音色描述:",
        "Voice description:",
        "Description:",
    ] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest.trim();
        }
    }
    let text = text
        .trim_matches(|ch| matches!(ch, '"' | '\'' | '“' | '”' | '「' | '」' | '`'))
        .trim();
    if text.is_empty() || text.len() > MAX_DESCRIPTION_BYTES {
        return None;
    }
    Some(text.to_owned())
}

pub(crate) async fn generate(
    llm_state: Option<&Arc<crate::llm::LlmState>>,
    allow_online: bool,
    analysis: VoiceAnalysis,
    traits: &[String],
    transcript: Option<&str>,
    locale: &str,
) -> GeneratedVoiceDescription {
    let fallback = template_description(analysis, traits, locale);
    let Some(state) = llm_state.filter(|_| allow_online) else {
        return GeneratedVoiceDescription {
            description: fallback,
            source: DescriptionSource::Template,
            llm_fallback: false,
        };
    };
    let default_model = match state.snapshot() {
        Ok(snapshot) => snapshot.default_model,
        Err(_) => None,
    };
    let Some(selected) = default_model else {
        return GeneratedVoiceDescription {
            description: fallback,
            source: DescriptionSource::Template,
            llm_fallback: false,
        };
    };
    let lease = match state.acquire(&selected) {
        Ok(lease) => lease,
        Err(_) => {
            return GeneratedVoiceDescription {
                description: fallback,
                source: DescriptionSource::Template,
                llm_fallback: true,
            };
        }
    };
    let model = match crate::llm::model(&lease) {
        Ok(model) => model,
        Err(_) => {
            return GeneratedVoiceDescription {
                description: fallback,
                source: DescriptionSource::Template,
                llm_fallback: true,
            };
        }
    };
    let prompt = build_prompt(analysis, traits, transcript, locale);
    let request = CompletionRequest::new(prompt).max_tokens(256);
    let response = tokio::time::timeout(LLM_TIMEOUT, crate::llm::call(&model, request)).await;
    match response {
        Ok(Ok(reply)) => match sanitize_llm_output(&reply.text()) {
            Some(description) => GeneratedVoiceDescription {
                description,
                source: DescriptionSource::Llm,
                llm_fallback: false,
            },
            None => GeneratedVoiceDescription {
                description: fallback,
                source: DescriptionSource::Template,
                llm_fallback: true,
            },
        },
        _ => GeneratedVoiceDescription {
            description: fallback,
            source: DescriptionSource::Template,
            llm_fallback: true,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn full_female_analysis() -> VoiceAnalysis {
        VoiceAnalysis {
            hz: 215,
            span: 9,
            balance: -17,
            gender: Some(VoiceGender::Female),
            band: Some(AgeBand::Twenties),
            gender_checked: true,
            age_checked: true,
            ecapa_v1: Some([10, 35]),
        }
    }

    fn acoustic_only_analysis() -> VoiceAnalysis {
        VoiceAnalysis {
            hz: 132,
            span: 6,
            balance: -22,
            gender: None,
            band: None,
            gender_checked: false,
            age_checked: false,
            ecapa_v1: None,
        }
    }

    #[test]
    fn zh_template_uses_casting_keywords_and_deduplicates_traits() {
        let text = template_description(
            full_female_analysis(),
            &["温暖柔和".into(), "温暖柔和".into(), "中音".into()],
            "zh-CN",
        );
        assert!(text.contains("青年女声（听感约 20–29 岁）"));
        assert!(text.contains("中音"));
        assert!(text.contains("语调起伏适中"));
        assert!(text.contains("高频适中"));
        assert!(text.contains("声线偏年轻"));
        assert!(text.contains("温暖柔和"));
        assert_eq!(text.matches("温暖柔和").count(), 1);
        assert_eq!(text.matches("中音").count(), 1);
    }

    #[test]
    fn acoustic_only_template_omits_gender_and_pitch_band() {
        let zh = template_description(acoustic_only_analysis(), &[], "zh");
        assert!(!zh.contains("男") && !zh.contains("女"));
        assert!(zh.contains("基频约 132 Hz"));
        assert!(zh.contains("语调平稳"));
        assert!(zh.contains("高频较少"));

        let en = template_description(acoustic_only_analysis(), &[], "en");
        assert!(en.contains("132 Hz"));
        assert!(en.contains("steady intonation"));
        assert!(en.contains("warmer"));
    }

    #[test]
    fn sanitize_strips_prefixes_quotes_and_rejects_empty() {
        assert_eq!(
            sanitize_llm_output("声音描述：「青年女声，音色清亮，语调平稳。」").as_deref(),
            Some("青年女声，音色清亮，语调平稳。")
        );
        assert_eq!(
            sanitize_llm_output("```\n\"Warm mid-pitched male voice.\"\n```").as_deref(),
            Some("Warm mid-pitched male voice.")
        );
        assert_eq!(sanitize_llm_output("   \"\"  "), None);
    }

    #[tokio::test]
    async fn online_consent_limits_the_actual_provider_request_and_never_retries_on_refusal() {
        use crate::llm::test_support::{Fixture, configured};
        use serde_json::json;
        let (sent, received) = std::sync::mpsc::channel();
        let server = Fixture::new(move |_, head, body| {
            sent.send((head.to_owned(), body.clone())).unwrap();
            (
                200,
                json!({
                    "id":"test","object":"chat.completion","model":"test",
                    "choices":[{"index":0,"message":{"role":"assistant","content":"清澈自然。"},
                        "finish_reason":"stop"}],
                    "usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}
                }),
            )
        });
        let (_dir, state, model, _) = configured(&server.endpoint);
        state.set_default(Some(model)).unwrap();
        let transcript = format!("{}private-tail", "甲".repeat(120));
        let traits = vec![
            "清亮通透".to_owned(),
            "private-name.wav".to_owned(),
            "private-edit".to_owned(),
        ];
        let run = |allow| {
            generate(
                Some(&state),
                allow,
                full_female_analysis(),
                &traits,
                Some(&transcript),
                "zh",
            )
        };
        assert_eq!(run(false).await.source, DescriptionSource::Template);
        assert!(received.try_recv().is_err());
        let response = run(true).await;
        assert_eq!(response.source, DescriptionSource::Llm);
        assert_eq!(response.description, "清澈自然。");
        let (head, body) = received.try_recv().unwrap();
        assert!(head.starts_with("POST /v1/chat/completions "));
        assert_eq!(body["messages"].as_array().unwrap().len(), 1);
        let prompt = body["messages"][0]["content"].to_string();
        assert!(prompt.contains(&"甲".repeat(120)));
        assert!(prompt.contains("清亮通透"));
        assert!(prompt.contains("215 Hz"));
        for forbidden in [
            "private-",
            "Timbre age cue",
            "ecapa",
            "base64",
            "input_audio",
        ] {
            assert!(!body.to_string().contains(forbidden));
        }
        assert_eq!(run(false).await.source, DescriptionSource::Template);
        assert!(received.try_recv().is_err());
    }

    #[tokio::test]
    async fn generate_without_llm_returns_template_without_fallback_flag() {
        let result = generate(None, false, full_female_analysis(), &[], None, "zh").await;
        assert_eq!(result.source, DescriptionSource::Template);
        assert!(!result.llm_fallback);
        assert!(result.description.contains("青年女声"));
    }
}

//! Host-layer style instruction contract mirrored from `talechime` for IPC and admission validation.
//!
//! Engine-internal protocol types never leak into `bindings.ts`; this module maps
//! `talechime::StyleSpec` into `specta`-exported types and enforces style rules
//! before launching background synthesis jobs.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub(crate) struct StyleOption {
    pub value: String,
    pub label_zh: String,
    pub label_en: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub(crate) struct StyleTagGroup {
    pub id: String,
    pub label_zh: String,
    pub label_en: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exclusive_with: Vec<String>,
    pub options: Vec<StyleOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum StyleSpec {
    SingleChoice {
        options: Vec<StyleOption>,
    },
    TagGroups {
        separator: String,
        groups: Vec<StyleTagGroup>,
    },
    FreeText {
        max_chars: u32,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        forbidden_substrings: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recommended_max_chars: Option<u32>,
        placeholder_zh: String,
        placeholder_en: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        presets: Vec<StyleOption>,
    },
}

impl From<talechime::StyleOption> for StyleOption {
    fn from(source: talechime::StyleOption) -> Self {
        Self {
            value: source.value,
            label_zh: source.label_zh,
            label_en: source.label_en,
            aliases: source.aliases,
        }
    }
}

impl From<talechime::StyleTagGroup> for StyleTagGroup {
    fn from(source: talechime::StyleTagGroup) -> Self {
        Self {
            id: source.id,
            label_zh: source.label_zh,
            label_en: source.label_en,
            exclusive_with: source.exclusive_with,
            options: source.options.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<talechime::StyleSpec> for StyleSpec {
    fn from(source: talechime::StyleSpec) -> Self {
        match source {
            talechime::StyleSpec::SingleChoice { options } => Self::SingleChoice {
                options: options.into_iter().map(Into::into).collect(),
            },
            talechime::StyleSpec::TagGroups { separator, groups } => Self::TagGroups {
                separator,
                groups: groups.into_iter().map(Into::into).collect(),
            },
            talechime::StyleSpec::FreeText {
                max_chars,
                forbidden_substrings,
                recommended_max_chars,
                placeholder_zh,
                placeholder_en,
                presets,
            } => Self::FreeText {
                max_chars: u32::try_from(max_chars).unwrap_or(u32::MAX),
                forbidden_substrings,
                recommended_max_chars: recommended_max_chars
                    .map(|limit| u32::try_from(limit).unwrap_or(u32::MAX)),
                placeholder_zh,
                placeholder_en,
                presets: presets.into_iter().map(Into::into).collect(),
            },
        }
    }
}

/// Validate an optional style instruction against the target model's declared contract.
pub(crate) fn validate_for_model(
    registry: &talechime::Registry,
    backend: &str,
    model: &str,
    style: Option<&str>,
) -> Result<(), String> {
    let Some(raw) = style.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    let capabilities = registry
        .capabilities_for(backend, (!model.is_empty()).then_some(model))
        .map_err(|error| error.to_string())?;
    if !capabilities.style {
        return Err("this model does not support style instructions".into());
    }
    if let Some(spec) = &capabilities.style_spec {
        spec.validate(raw)
    } else if raw.chars().count() > 200 {
        Err("style exceeds 200 characters".into())
    } else {
        Ok(())
    }
}

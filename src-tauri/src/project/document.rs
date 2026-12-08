//! In-memory project validation; persistence is owned by the local database use cases.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(crate) const MAX_SOURCE: usize = 64 * 1024 * 1024;
pub(crate) const MAX_TOTAL: usize = 128 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Source {
    pub id: String,
    pub filename: String,
    pub encoding: String,
    pub raw_sha256: String,
    pub text: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Chapter {
    pub id: String,
    pub source_id: String,
    pub title: String,
    pub start: u32,
    pub end: u32,
    pub heading: Option<u32>,
    pub volume_id: Option<String>,
    pub predecessor_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Volume {
    pub id: String,
    pub source_id: String,
    pub title: String,
    pub line: u32,
    pub manual: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Correction {
    pub source_id: String,
    pub line: u32,
    pub include: bool,
    pub title: Option<String>,
    pub volume_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProjectData {
    pub id: String,
    pub title: String,
    pub description: String,
    pub revision: u32,
    pub sources: Vec<Source>,
    pub chapters: Vec<Chapter>,
    #[serde(default)]
    pub excluded_chapters: Vec<super::cleanup::CleanupCandidate>,
    pub volumes: Vec<Volume>,
    pub corrections: Vec<Correction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProjectDocument {
    pub project: ProjectData,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, thiserror::Error,
)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProjectError {
    #[error("invalid_format")]
    InvalidFormat,
    #[error("unsupported_version")]
    UnsupportedVersion,
    #[error("invalid_project")]
    InvalidProject,
    #[error("checksum_mismatch")]
    ChecksumMismatch,
    #[error("too_large")]
    TooLarge,
    #[error("read_failed")]
    ReadFailed,
    #[error("write_failed")]
    WriteFailed,
    #[error("dialog_failed")]
    DialogFailed,
    #[error("conflict")]
    Conflict,
    #[error("duplicate_source")]
    DuplicateSource,
    #[error("busy")]
    Busy,
    #[error("invalid_encoding")]
    InvalidEncoding,
    #[error("invalid_rule")]
    InvalidRule,
    #[error("cancelled")]
    Cancelled,
    #[error("not_found")]
    NotFound,
}

pub(crate) fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn text(value: &str, max: usize) -> bool {
    !value
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .is_empty()
        && value.chars().count() <= max
        && !value.contains('\0')
}
fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Each entry includes its original line ending. The final newline creates no extra empty line.
pub(crate) fn line_ranges(text: &str) -> Vec<(u32, u32)> {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    let mut start = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' => {
                i += 1;
                if bytes.get(i) == Some(&b'\n') {
                    i += 1;
                }
                ranges.push((start as u32, i as u32));
                start = i;
            }
            b'\n' => {
                i += 1;
                ranges.push((start as u32, i as u32));
                start = i;
            }
            _ => i += 1,
        }
    }
    if start < bytes.len() {
        ranges.push((start as u32, bytes.len() as u32));
    }
    ranges
}

impl ProjectDocument {
    pub(crate) fn new(id: String, title: String, description: String) -> Self {
        Self {
            project: ProjectData {
                id,
                title,
                description,
                revision: 1,
                sources: Vec::new(),
                chapters: Vec::new(),
                excluded_chapters: Vec::new(),
                volumes: Vec::new(),
                corrections: Vec::new(),
            },
        }
    }

    pub(crate) fn validate(&self) -> Result<(), ProjectError> {
        self.validate_draft()?;
        if self.project.sources.is_empty() || self.project.chapters.is_empty() {
            return Err(ProjectError::InvalidProject);
        }
        Ok(())
    }

    pub(crate) fn validate_draft(&self) -> Result<(), ProjectError> {
        let p = &self.project;
        if !text(&p.id, 128)
            || p.id == "sample"
            || !text(&p.title, 80)
            || p.description.chars().count() > 500
            || p.description.contains('\0')
            || p.revision == 0
            || p.sources.len() > 128
            || p.chapters.len() + p.excluded_chapters.len() > 10_000
            || (!p.sources.is_empty() && p.chapters.is_empty())
        {
            return Err(ProjectError::InvalidProject);
        }
        let sources = validate_sources(&p.sources)?;
        let indexes: HashMap<_, _> = p
            .sources
            .iter()
            .map(|s| (&s.id, line_ranges(&s.text)))
            .collect();
        let volumes = validate_volumes(&p.volumes, &indexes)?;
        validate_chapter_partition(p, &sources, &indexes, &volumes)?;
        validate_corrections(&p.corrections, &indexes, &volumes)
    }
}

type SourceIndex<'a> = HashMap<&'a String, Vec<(u32, u32)>>;
type VolumeSources<'a> = HashMap<&'a String, &'a String>;

fn validate_sources(sources: &[Source]) -> Result<HashMap<&String, &Source>, ProjectError> {
    let mut by_id = HashMap::new();
    let mut total = 0;
    for s in sources {
        if !text(&s.id, 128)
            || by_id.insert(&s.id, s).is_some()
            || !text(&s.filename, 255)
            || !text(&s.text, usize::MAX)
            || !matches!(s.encoding.as_str(), "utf-8" | "gb18030" | "gbk")
            || !digest(&s.raw_sha256)
        {
            return Err(ProjectError::InvalidProject);
        }
        total += s.text.len();
        if s.text.len() > MAX_SOURCE || total > MAX_TOTAL {
            return Err(ProjectError::TooLarge);
        }
        if hash(s.text.as_bytes()) != s.sha256 {
            return Err(ProjectError::ChecksumMismatch);
        }
    }
    Ok(by_id)
}

fn validate_volumes<'a>(
    volumes: &'a [Volume],
    indexes: &SourceIndex<'_>,
) -> Result<VolumeSources<'a>, ProjectError> {
    let mut source_by_volume = HashMap::new();
    for v in volumes {
        if !text(&v.id, 128)
            || source_by_volume.insert(&v.id, &v.source_id).is_some()
            || !text(&v.title, 120)
            || indexes
                .get(&v.source_id)
                .and_then(|lines| lines.get(v.line as usize))
                .is_none()
        {
            return Err(ProjectError::InvalidProject);
        }
    }
    Ok(source_by_volume)
}

fn validate_chapter_partition(
    project: &ProjectData,
    sources: &HashMap<&String, &Source>,
    indexes: &SourceIndex<'_>,
    volumes: &VolumeSources<'_>,
) -> Result<(), ProjectError> {
    let mut ids = HashSet::new();
    let mut active_ends: HashMap<&String, u32> = HashMap::new();
    let mut ranges: HashMap<&String, Vec<(u32, u32)>> = HashMap::new();
    let chapters = project
        .chapters
        .iter()
        .map(|chapter| (chapter, true))
        .chain(
            project
                .excluded_chapters
                .iter()
                .map(|item| (&item.chapter, false)),
        );
    for (c, active) in chapters {
        let s = sources
            .get(&c.source_id)
            .ok_or(ProjectError::InvalidProject)?;
        if !text(&c.id, 128)
            || !ids.insert(&c.id)
            || !text(&c.title, 120)
            || c.start >= c.end
            || c.end as usize > s.text.len()
            || !s.text.is_char_boundary(c.start as usize)
            || !s.text.is_char_boundary(c.end as usize)
            || s.text[c.start as usize..c.end as usize]
                .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
                .is_empty()
        {
            return Err(ProjectError::InvalidProject);
        }
        let mut predecessors = HashSet::new();
        if c.predecessor_ids.len() > 10_000
            || c.predecessor_ids
                .iter()
                .any(|id| !text(id, 128) || id == &c.id || !predecessors.insert(id))
        {
            return Err(ProjectError::InvalidProject);
        }
        if let Some(line) = c.heading {
            let (start, end) = *indexes[&c.source_id]
                .get(line as usize)
                .ok_or(ProjectError::InvalidProject)?;
            if start < c.start || end > c.end {
                return Err(ProjectError::InvalidProject);
            }
        }
        if active
            && (c
                .volume_id
                .as_ref()
                .is_some_and(|id| volumes.get(id).copied() != Some(&c.source_id))
                || active_ends
                    .insert(&c.source_id, c.end)
                    .is_some_and(|end| end > c.start))
        {
            return Err(ProjectError::InvalidProject);
        }
        ranges
            .entry(&c.source_id)
            .or_default()
            .push((c.start, c.end));
    }
    for s in sources.values() {
        let ranges = ranges.get_mut(&s.id).ok_or(ProjectError::InvalidProject)?;
        ranges.sort_unstable();
        let mut expected_start = 0;
        for &(start, end) in ranges.iter() {
            if start != expected_start {
                return Err(ProjectError::InvalidProject);
            }
            expected_start = end;
        }
        if expected_start != s.text.len() as u32 {
            return Err(ProjectError::InvalidProject);
        }
    }
    Ok(())
}

fn validate_corrections(
    corrections: &[Correction],
    indexes: &SourceIndex<'_>,
    volumes: &VolumeSources<'_>,
) -> Result<(), ProjectError> {
    let mut corrected_locations = HashSet::new();
    for c in corrections {
        if !corrected_locations.insert((&c.source_id, c.line))
            || indexes
                .get(&c.source_id)
                .and_then(|lines| lines.get(c.line as usize))
                .is_none()
            || c.title.as_ref().is_some_and(|t| !text(t, 120))
            || c.volume_id
                .as_ref()
                .is_some_and(|id| volumes.get(id).copied() != Some(&c.source_id))
        {
            return Err(ProjectError::InvalidProject);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn doc() -> ProjectDocument {
        let mut doc = ProjectDocument::new("project".into(), "测试".into(), "".into());
        let source = "\u{feff}第一章\r\n原文😀e\u{301}\r结束\n".to_owned();
        doc.project.sources.push(Source {
            id: "s".into(),
            filename: "book.txt".into(),
            encoding: "utf-8".into(),
            raw_sha256: hash(source.as_bytes()),
            sha256: hash(source.as_bytes()),
            text: source.clone(),
        });
        doc.project.chapters.push(Chapter {
            id: "c".into(),
            source_id: "s".into(),
            title: "第一章".into(),
            start: 0,
            end: source.len() as u32,
            heading: Some(0),
            volume_id: None,
            predecessor_ids: Vec::new(),
        });
        doc
    }
    #[test]
    fn rejects_missing_overlapping_and_mid_character_ranges() {
        for start in [1, 3, 999] {
            let mut d = doc();
            d.project.chapters[0].start = start;
            assert_eq!(d.validate(), Err(ProjectError::InvalidProject));
        }
        let mut d = doc();
        d.project.chapters[0].end -= 1;
        assert_eq!(d.validate(), Err(ProjectError::InvalidProject));
    }
    #[test]
    fn bom_only_source_is_rejected() {
        let mut d = doc();
        let source = &mut d.project.sources[0];
        source.text = "\u{feff}\r\n ".into();
        source.sha256 = hash(source.text.as_bytes());
        source.raw_sha256 = source.sha256.clone();
        d.project.chapters[0].end = source.text.len() as u32;
        assert_eq!(d.validate(), Err(ProjectError::InvalidProject));
    }

    #[test]
    fn invalid_partition_and_source_references_are_rejected() {
        for mode in 0..6 {
            let mut d = doc();
            match mode {
                0 => d.project.chapters.clear(),
                1 => {
                    let mut duplicate = d.project.chapters[0].clone();
                    duplicate.id = "other".into();
                    d.project.chapters.push(duplicate);
                }
                2 => d.project.chapters[0].source_id = "missing".into(),
                3 => d.project.chapters[0].end = u32::MAX,
                4 => {
                    d.project.chapters[0].start = 6;
                    d.project.chapters[0].end = 3;
                }
                _ => {
                    d.project.chapters[0].start = 0;
                    d.project.chapters[0].end = 0;
                }
            }
            assert_eq!(
                d.validate(),
                Err(ProjectError::InvalidProject),
                "case {mode}"
            );
        }
    }

    #[test]
    fn source_checksum_is_validated() {
        let mut d = doc();
        d.project.sources[0].text.push('!');
        assert_eq!(d.validate(), Err(ProjectError::ChecksumMismatch));
    }
}

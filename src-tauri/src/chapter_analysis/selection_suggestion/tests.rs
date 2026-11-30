use super::*;
use serde_json::json;

#[test]
fn excerpt_keeps_utf8_boundaries_and_never_crosses_chapters() {
    let before = "界".repeat(500);
    let after = "风".repeat(500);
    let selected = "阿岚说🙂";
    let text = format!("上章{before}{selected}{after}下章");
    let source = SourceBinding {
        project_id: "project".into(),
        chapter_id: "chapter".into(),
        source_id: "source".into(),
        sha256: "fixture".into(),
        start: "上章".len() as u32,
        end: (text.len() - "下章".len()) as u32,
    };
    let range = ByteRange {
        start: ("上章".len() + before.len()) as u32,
        end: ("上章".len() + before.len() + selected.len()) as u32,
    };
    assert_eq!(
        excerpt(&text, &source, &range),
        Some(json!({
            "before": "界".repeat(400),
            "selection": selected,
            "after": "风".repeat(400),
        }))
    );
    assert!(
        excerpt(
            &text,
            &source,
            &ByteRange {
                start: range.start + 1,
                end: range.end
            }
        )
        .is_none()
    );
    assert!(
        excerpt(
            &text,
            &source,
            &ByteRange {
                start: 0,
                end: range.end
            }
        )
        .is_none()
    );
}

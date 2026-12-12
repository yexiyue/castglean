//! Synchronous cleanup of superseded casting previews.
use std::collections::BTreeSet;
pub(super) fn reap(path: &std::path::Path, live: &BTreeSet<String>) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(path) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".wav")) else {
            continue;
        };
        if entry.file_type()?.is_file() && uuid::Uuid::parse_str(id).is_ok() && !live.contains(id) {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn reaper_preserves_live_and_unrelated_files() {
    let root = tempfile::tempdir().unwrap();
    let live = uuid::Uuid::new_v4().to_string();
    let superseded = uuid::Uuid::new_v4().to_string();
    let current = root.path().join(format!("{live}.wav"));
    let previous = root.path().join(format!("{superseded}.wav"));
    let unrelated = root.path().join("unrelated.wav");
    for path in [&current, &previous, &unrelated] {
        std::fs::write(path, b"fixture").unwrap();
    }
    reap(root.path(), &BTreeSet::from([live])).unwrap();
    assert!(current.is_file());
    assert!(unrelated.is_file());
    assert!(!previous.exists());
}

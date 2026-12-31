use super::*;

#[test]
fn cache_lifecycle() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = "a".repeat(64);
    let b = "b".repeat(64);
    let first = "1".repeat(64);
    let second = "2".repeat(64);
    let bytes = b"\x89PNG\r\n\x1a\nfixture";
    let limit = 2 * (bytes.len() + HEADER) as u64;
    let generation = support_cache_generation();
    assert!(location(root, "../", &first).is_err());
    assert!(save(root, &a, &first, b"not image", generation, limit).is_err());
    save(root, &a, &first, bytes, generation, limit).unwrap();
    assert_eq!(read(root, &b, &first), None);
    save(root, &a, &second, bytes, generation, limit).unwrap();
    for (key, secs) in [(&first, 1), (&second, 2)] {
        fs::File::options()
            .write(true)
            .open(location(root, &a, key).unwrap())
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(secs))
            .unwrap();
    }
    assert_eq!(read(root, &a, &first).as_deref(), Some(bytes.as_slice()));
    save(root, &b, &first, bytes, generation, limit).unwrap();
    assert!(read(root, &a, &second).is_none());
    assert!(read(root, &a, &first).is_some());
    let path = location(root, &a, &first).unwrap();
    let mut corrupted = fs::read(&path).unwrap();
    *corrupted.last_mut().unwrap() ^= 1;
    fs::write(path, corrupted).unwrap();
    assert!(read(root, &a, &first).is_none());
    let keep = root.join(DIR).join(format!("{a}.{first}.personal.partial"));
    fs::write(&keep, b"keep").unwrap();
    let interrupted = root.join(DIR).join(format!("{a}.{second}.abcdef.partial"));
    fs::write(&interrupted, bytes).unwrap();
    assert_eq!(clear(root, Some(&a)).unwrap(), 2);
    assert!(!interrupted.exists());
    assert!(save(root, &a, &first, bytes, generation, limit).is_err());
    assert!(read(root, &a, &first).is_none());
    assert!(read(root, &b, &first).is_some());
    assert_eq!(clear(root, None).unwrap(), 1);
    assert_eq!(clear(root, None).unwrap(), 0);
    assert!(keep.exists());
}
#[cfg(unix)]
#[test]
fn ignores_file_links_and_rejects_linked_directory() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let key = "a".repeat(64);
    let outside = root.join("keep");
    fs::write(&outside, b"keep").unwrap();
    fs::create_dir(root.join(DIR)).unwrap();
    let file = location(root, &key, &key).unwrap();
    symlink(&outside, &file).unwrap();
    assert!(read(root, &key, &key).is_none());
    assert!(entries(&root.join(DIR), None).unwrap().is_empty());
    fs::remove_file(file).unwrap();
    fs::remove_dir(root.join(DIR)).unwrap();
    symlink(root, root.join(DIR)).unwrap();
    assert!(directory(root, true).is_err());
    assert!(outside.exists());
}

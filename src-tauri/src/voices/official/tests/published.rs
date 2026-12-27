//! Smoke tests for the exact public directory shipped with this client.
use super::super::{RELEASE, download, previous};

#[test]
fn previous_proofs_are_bound_to_the_reissued_package() {
    let data = tempfile::tempdir().unwrap();
    for mut voice in RELEASE.unwrap().load().unwrap().voices {
        let (prior, digest) = previous::package(&voice).unwrap();
        assert!(prior.valid(&voice.files.package.path, 16 << 20));
        assert_ne!(prior.sha256, voice.files.package.sha256);
        assert_ne!(digest, voice.asset_digest);
        assert!(download::cached(data.path(), &prior).unwrap().is_none());
        voice.files.package.sha256 = prior.sha256;
        assert!(previous::package(&voice).is_none());
    }
    assert_eq!(std::fs::read_dir(data.path()).unwrap().count(), 0);
}

#[test]
fn pinned_release_loads_offline() {
    let pin = RELEASE.expect("release pin");
    assert_eq!(pin.repo, "yexiyue/castglean-voices");
    let snapshot = pin.load().unwrap();
    assert_eq!(snapshot.release, "1.0.1");
    assert_eq!(snapshot.min_client, "0.1.0");
    assert_eq!(snapshot.voices.len(), 22);
    for voice in snapshot.voices {
        let entry = voice.into_view(None);
        assert_eq!(entry.attribution, "TaleTwill");
        assert!(entry.terms.contains("仅限非商业用途"));
        assert_eq!(entry.preview_model, "qwen/1.7b-base");
        assert!(entry.models.contains(&entry.preview_model));
    }
}

#[test]
#[ignore = "Downloads all public previews and voice packages from the pinned HF commit"]
fn published_files_download_and_reopen_offline() {
    let user = tempfile::tempdir().unwrap();
    let pin = RELEASE.expect("release pin");
    let mut cache = download::Cache {
        data: user.path().join("data"),
        cache: user.path().join("cache"),
        pin,
    };
    let snapshot = pin.load().unwrap();
    for offline in [false, true] {
        if offline {
            // No remote artifact can resolve at this revision. All reads must hit the disk cache.
            cache.pin.commit = "0000000000000000000000000000000000000000";
        }
        for voice in &snapshot.voices {
            for file in [&voice.files.package, &voice.files.preview] {
                let mut observed = Vec::new();
                let (path, bytes) =
                    tauri::async_runtime::block_on(cache.fetch(file, |count| observed.push(count)))
                        .unwrap_or_else(|error| panic!("{}: {error}", file.path));
                assert!(file.matches(&bytes));
                let base = if file.path.ends_with(".voice") {
                    &cache.data
                } else {
                    &cache.cache
                };
                assert!(path.starts_with(base));
                assert_eq!(observed.last(), Some(&file.bytes));
                assert!(observed.windows(2).all(|counts| counts[0] <= counts[1]));
                if offline {
                    assert_eq!(observed, [file.bytes]);
                }
            }
        }
    }
}

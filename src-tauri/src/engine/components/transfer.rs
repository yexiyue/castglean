//! Resume a single pinned archive. Bytes are never extracted before full SHA-256 verification.
use super::{ComponentPart, ComponentPhase, Job, catalog::Asset, install::Stage};
use anyhow::{Context, ensure};
use rig_reqwest::reqwest::{self, StatusCode, header};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::atomic::Ordering, time::Duration};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};

async fn hash(file: &mut fs::File, job: &Job) -> anyhow::Result<Sha256> {
    job.set(ComponentPhase::Verifying);
    let mut hasher = Sha256::new();
    let mut buf = vec![0; 256 * 1024];
    loop {
        job.check()?;
        let n = file.read(&mut buf).await?;
        if n == 0 {
            return Ok(hasher);
        }
        hasher.update(&buf[..n]);
    }
}

async fn request(
    client: &reqwest::Client,
    asset: &Asset,
    offset: u64,
    job: &Job,
) -> anyhow::Result<(reqwest::Response, bool)> {
    let mut resume = offset > 0;
    loop {
        let mut request = client
            .get(&asset.url)
            .header(header::ACCEPT_ENCODING, "identity");
        if resume {
            request = request.header(header::RANGE, format!("bytes={offset}-"));
        }
        let response = tokio::select! {
            _ = job.cancel.cancelled() => anyhow::bail!("cancelled"),
            response = request.send() => response?,
        };
        let ranged = response.status() == StatusCode::PARTIAL_CONTENT;
        let expected = format!("bytes {offset}-{}/{}", asset.bytes - 1, asset.bytes);
        let range_matches = response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|s| s.to_str().ok())
            == Some(expected.as_str())
            && response
                .content_length()
                .is_none_or(|len| len == asset.bytes - offset);
        if resume
            && (response.status() == StatusCode::RANGE_NOT_SATISFIABLE
                || (ranged && !range_matches))
        {
            resume = false;
            continue;
        }
        ensure!(response.status() == StatusCode::OK || (resume && ranged));
        ensure!(
            response
                .content_length()
                .is_none_or(|n| n == asset.bytes - if ranged { offset } else { 0 })
        );
        return Ok((response, ranged));
    }
}

pub(super) async fn archive(
    part: ComponentPart,
    asset: &Asset,
    job: &Job,
) -> anyhow::Result<std::fs::File> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()?;
    acquire(&client, part, asset, job).await
}

async fn regular(path: &Path) -> anyhow::Result<Option<u64>> {
    match fs::symlink_metadata(path).await {
        Ok(meta) => {
            ensure!(meta.is_file());
            Ok(Some(meta.len()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

async fn acquire(
    client: &reqwest::Client,
    part: ComponentPart,
    asset: &Asset,
    job: &Job,
) -> anyhow::Result<std::fs::File> {
    ensure!(
        asset.sha256.len() == 64
            && asset.sha256.bytes().all(|c| c.is_ascii_hexdigit())
            && asset.bytes > 0
    );
    fs::create_dir_all(&job.cache).await?;
    let path = job.cache.join(format!("{}.zip", asset.sha256));
    let partial = path.with_extension("part");
    if let Some(len) = regular(&path).await? {
        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .await?;
        if len == asset.bytes
            && format!("{:x}", hash(&mut file, job).await?.finalize()) == asset.sha256
        {
            job.reused.fetch_add(len, Ordering::Relaxed);
            file.rewind().await?;
            let file = file.into_std().await;
            let _ = file.set_modified(std::time::SystemTime::now());
            return Ok(file);
        }
        drop(file);
        fs::remove_file(&path).await?;
    }
    loop {
        job.check()?;
        let mut offset = regular(&partial).await?.unwrap_or(0);
        if offset > asset.bytes {
            fs::remove_file(&partial).await?;
            offset = 0;
        }
        let original_len = offset;
        if offset < asset.bytes {
            job.set(ComponentPhase::Download {
                part,
                received: offset,
                total: asset.bytes,
            });
            let (mut response, ranged) = request(client, asset, offset, job)
                .await
                .context(Stage("download"))?;
            // If a server ignores Range, keep the previous prefix until the
            // replacement stream passes it. A second interruption must not
            // discard progress from the first attempt.
            if !ranged && offset > 0 {
                offset = 0;
                job.set(ComponentPhase::Download {
                    part,
                    received: 0,
                    total: asset.bytes,
                });
            }
            let mut file = fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(&partial)
                .await?;
            let mut size = offset;
            loop {
                let chunk = tokio::select! {
                    _ = job.cancel.cancelled() => {
                        file.flush().await?;
                        anyhow::bail!("cancelled")
                    },
                    data = response.chunk() => data.context(Stage("download"))?,
                };
                let Some(chunk) = chunk else { break };
                let skip = original_len.saturating_sub(size).min(chunk.len() as u64) as usize;
                size += chunk.len() as u64;
                ensure!(size <= asset.bytes, Stage("integrity"));
                file.write_all(&chunk[skip..]).await?;
                job.advance(chunk.len() as u64);
            }
            file.flush().await?;
            ensure!(size == asset.bytes, Stage("download"));
        }
        let mut file = fs::File::open(&partial).await?;
        let valid = file.metadata().await?.len() == asset.bytes
            && format!("{:x}", hash(&mut file, job).await?.finalize()) == asset.sha256;
        if !valid {
            drop(file);
            fs::remove_file(&partial).await?;
            if original_len > 0 {
                continue;
            }
            anyhow::bail!(Stage("integrity"));
        }
        file.rewind().await?;
        fs::rename(&partial, &path).await?;
        job.resumed.fetch_add(offset, Ordering::Relaxed);
        return Ok(file.into_std().await);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    const FULL: &str = "200 OK\r\nContent-Length: 6\r\n\r\nabcdef";
    const RANGE: &str =
        "206 Partial Content\r\nContent-Range: bytes 3-5/6\r\nContent-Length: 3\r\n\r\ndef";
    async fn scenario(
        prefix: &str,
        responses: Vec<&'static str>,
        expected_net: u64,
        expected_resume: u64,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let job = Job {
            cache: dir.path().into(),
            ..Job::default()
        };
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let asset = Asset {
            url: format!("http://{}/payload", server.local_addr().unwrap()),
            bytes: 6,
            sha256: format!("{:x}", Sha256::digest(b"abcdef")),
            files: Default::default(),
        };
        let partial = job.cache.join(format!("{}.part", asset.sha256));
        fs::write(&partial, prefix).await.unwrap();
        let handle = std::thread::spawn(move || {
            for (i, reply) in responses.into_iter().enumerate() {
                let (mut stream, _) = server.accept().unwrap();
                let mut data = [0; 4096];
                let n = stream.read(&mut data).unwrap();
                assert_eq!(
                    String::from_utf8_lossy(&data[..n])
                        .to_lowercase()
                        .contains("range: bytes=3-"),
                    i == 0
                );
                write!(stream, "HTTP/1.1 {reply}").unwrap();
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let run = || acquire(&client, ComponentPart::Program, &asset, &job);
        drop(run().await.unwrap());
        handle.join().unwrap();
        assert_eq!(job.done.load(Ordering::Relaxed), expected_net);
        assert_eq!(job.resumed.load(Ordering::Relaxed), expected_resume);
        assert!(!partial.exists());
        super::super::cache::finish(&job.cache, "probe");
        // A second attempt after a failed device check has no server to contact.
        let mut data = String::new();
        run().await.unwrap().read_to_string(&mut data).unwrap();
        assert_eq!(data, "abcdef");
        assert_eq!(job.reused.load(Ordering::Relaxed), 6);
        assert_eq!(job.done.load(Ordering::Relaxed), expected_net);
    }
    #[tokio::test]
    async fn resumes_or_restarts_only_the_current_asset() {
        scenario("abc", vec![RANGE], 3, 3).await;
        scenario("abc", vec![FULL], 6, 0).await;
        scenario(
            "abc",
            vec![
                "416 Range Not Satisfiable\r\nContent-Length: 0\r\n\r\n",
                FULL,
            ],
            6,
            0,
        )
        .await;
        let wrong_range =
            "206 Partial Content\r\nContent-Range: bytes 2-5/6\r\nContent-Length: 4\r\n\r\ncdef";
        scenario("abc", vec![wrong_range, FULL], 6, 0).await;
        scenario("bad", vec![RANGE, FULL], 9, 0).await;
    }
    #[tokio::test]
    async fn paused_job_restarts_in_a_new_session_without_losing_its_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let new_job = || Job {
            cache: dir.path().into(),
            ..Job::default()
        };
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let asset = Asset {
            url: format!("http://{}/payload", server.local_addr().unwrap()),
            bytes: 6,
            sha256: format!("{:x}", Sha256::digest(b"abcdef")),
            files: Default::default(),
        };
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut data = [0; 4096];
            assert!(stream.read(&mut data).unwrap() > 0);
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nabc").unwrap();
            let (mut next, _) = server.accept().unwrap();
            let n = next.read(&mut data).unwrap();
            assert!(
                String::from_utf8_lossy(&data[..n])
                    .to_lowercase()
                    .contains("range: bytes=3-")
            );
            write!(next, "HTTP/1.1 {RANGE}").unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let job = new_job();
        let pause = async {
            while job.done.load(Ordering::Relaxed) < 3 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(!job.cancellable(true, true));
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(6), async {
            tokio::join!(
                acquire(&client, ComponentPart::Program, &asset, &job),
                pause
            )
        })
        .await
        .unwrap();
        assert!(result.is_err());
        assert!(matches!(job.snapshot().0, ComponentPhase::Pausing));
        let next = new_job();
        let mut data = String::new();
        acquire(&client, ComponentPart::Program, &asset, &next)
            .await
            .unwrap()
            .read_to_string(&mut data)
            .unwrap();
        handle.join().unwrap();
        assert_eq!(data, "abcdef");
        assert_eq!(next.resumed.load(Ordering::Relaxed), 3);
        assert_eq!(next.done.load(Ordering::Relaxed), 3);
    }

    #[tokio::test]
    async fn ignored_range_followed_by_disconnect_keeps_longer_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let job = Job {
            cache: dir.path().into(),
            ..Job::default()
        };
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let asset = Asset {
            url: format!("http://{}/payload", server.local_addr().unwrap()),
            bytes: 6,
            sha256: format!("{:x}", Sha256::digest(b"abcdef")),
            files: Default::default(),
        };
        let partial = job.cache.join(format!("{}.part", asset.sha256));
        fs::write(&partial, b"abc").await.unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut data = [0; 4096];
            assert!(stream.read(&mut data).unwrap() > 0);
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nab").unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        assert!(
            acquire(&client, ComponentPart::Program, &asset, &job)
                .await
                .is_err()
        );
        handle.join().unwrap();
        assert_eq!(fs::read(partial).await.unwrap(), b"abc");
    }

    #[tokio::test]
    async fn corrupt_cached_file_is_never_reused() {
        let dir = tempfile::tempdir().unwrap();
        let job = Job {
            cache: dir.path().into(),
            ..Job::default()
        };
        let asset = Asset {
            url: "invalid".into(),
            bytes: 3,
            sha256: format!("{:x}", Sha256::digest(b"abc")),
            files: Default::default(),
        };
        let path = job.cache.join(format!("{}.zip", asset.sha256));
        fs::write(&path, b"bad").await.unwrap();
        assert!(archive(ComponentPart::Program, &asset, &job).await.is_err());
        assert!(!path.exists());
        assert_eq!(job.reused.load(Ordering::Relaxed), 0);
    }
}

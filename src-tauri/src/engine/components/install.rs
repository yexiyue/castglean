use super::{
    ComponentPart, ComponentPhase, Job, archive,
    catalog::{Accelerator, Asset, Plan, plans, revision, root, runtimes},
};
use anyhow::Context;
use std::fs;
use std::path::Path;

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub(crate) struct Stage(pub &'static str);

pub(super) async fn download(
    part: ComponentPart,
    key: &str,
    asset: &Asset,
    dir: &Path,
    job: &Job,
) -> anyhow::Result<()> {
    job.check()?;
    job.set(ComponentPhase::Verifying);
    let (name, pin, stage, task) = (key.to_owned(), asset.clone(), dir.to_owned(), job.clone());
    if !job.installed.as_os_str().is_empty()
        && tauri::async_runtime::spawn_blocking(move || {
            archive::reuse(&name, &pin, &task.installed, &stage, &task)
        })
        .await??
    {
        job.installed_bytes
            .fetch_add(asset.bytes, std::sync::atomic::Ordering::Relaxed);
        return Ok(());
    }
    let file = super::transfer::archive(part, asset, job).await?;
    job.check()?;
    job.set(ComponentPhase::Unpacking);
    let (name, pin, stage, task) = (key.to_owned(), asset.clone(), dir.to_owned(), job.clone());
    tauri::async_runtime::spawn_blocking(move || archive::extract(&name, &pin, file, &stage, &task))
        .await?
        .context(Stage("unpack"))
}

#[cfg(windows)]
fn probe_error(error: anyhow::Error) -> anyhow::Error {
    if error.is::<Stage>() {
        return error;
    }
    let fault = crate::engine::cuda::Fault::classify(&error);
    let reason = match (fault.stage, fault.reason) {
        (_, "timeout") => "timeout",
        (_, "unsupported_capability") => "unsupported_arch",
        ("driver", _) => "driver",
        ("runtime" | "load", _) | ("worker", "start_failed") => "runtime",
        _ => "probe",
    };
    error.context(Stage(reason))
}

async fn prepare(app: &tauri::AppHandle, plan: &Plan, dir: &Path, job: &Job) -> anyhow::Result<()> {
    let worker = plan.worker;
    download(ComponentPart::Program, &plan.key, worker, dir, job).await?;
    job.set(ComponentPhase::Checking);
    // Reuse system libraries only after a real probe, never on file presence alone.
    #[cfg(windows)]
    if plan.kind != Accelerator::Rocm
        && super::super::cuda::validate(app, plan.kind, dir.join("bin"))
            .await
            .is_ok()
    {
        job.check()?;
        return Ok(());
    }
    for (i, key) in plan.archives.iter().enumerate() {
        download(
            ComponentPart::Runtime {
                index: i as u32 + 1,
                count: plan.archives.len() as u32,
            },
            key,
            &runtimes()[*key],
            dir,
            job,
        )
        .await?;
    }
    #[cfg(windows)]
    {
        job.set(ComponentPhase::Checking);
        let bin = dir.join("bin");
        if plan.kind == Accelerator::Rocm {
            let arch = super::super::rocm::select(&bin)
                .await
                .map_err(probe_error)?
                .2;
            let key = format!("device-{arch}");
            let asset = runtimes().get(&key).context(Stage("unsupported_arch"))?;
            download(ComponentPart::Device, &key, asset, dir, job).await?;
            job.set(ComponentPhase::Checking);
            tokio::time::timeout(
                std::time::Duration::from_secs(90),
                super::super::rocm::validate(app, bin),
            )
            .await
            .context(Stage("timeout"))?
            .map_err(probe_error)?;
        } else {
            tokio::time::timeout(
                std::time::Duration::from_secs(90),
                super::super::cuda::validate(app, plan.kind, bin),
            )
            .await
            .context(Stage("timeout"))?
            .map_err(probe_error)?;
        }
    }
    #[cfg(not(windows))]
    let _ = app;
    job.check()
}

// Only an interrupted update may restore its backup. Removal uses a separate tombstone.
pub(crate) fn recover(app: &tauri::AppHandle) {
    let Ok(root) = root(app) else { return };
    for kind in [Accelerator::Cuda, Accelerator::Cudnn, Accelerator::Rocm] {
        let target = root.join(kind.name());
        let _ = restore(&target);
    }
}

fn restore(target: &Path) -> std::io::Result<()> {
    let old = target.with_extension("previous");
    if old.is_dir() && !target.exists() {
        fs::rename(old, target)?;
    }
    Ok(())
}

// Directory replacement on one volume. A failed rename restores the previous install.
fn replace(target: &Path, stage: Option<&Path>) -> anyhow::Result<()> {
    restore(target)?;
    let old = target.with_extension(if stage.is_some() {
        "previous"
    } else {
        "removed"
    });
    if old.exists() {
        fs::remove_dir_all(&old)?;
    }
    if target.exists() {
        fs::rename(target, &old)?
    }
    if let Some(new) = stage
        && let Err(error) = fs::rename(new, target)
    {
        if old.exists() {
            fs::rename(old, target)?
        }
        return Err(error.into());
    }
    if old.exists() {
        let _ = fs::remove_dir_all(old);
    }
    Ok(())
}

pub(super) async fn change(
    app: &tauri::AppHandle,
    kind: Accelerator,
    remove: bool,
    job: &Job,
) -> anyhow::Result<()> {
    let root = root(app)?;
    fs::create_dir_all(&root)?;
    let target = root.join(kind.name());
    if remove {
        job.begin_commit()?;
        job.set(ComponentPhase::Removing);
        if kind == Accelerator::Cuda && root.join("cudnn").exists() {
            return Err(Stage("dependency").into());
        }
        return replace(&target, None);
    }
    let plan = plans(app)
        .await
        .into_iter()
        .find(|p| p.kind == kind)
        .context(Stage("unsupported"))?;
    let stage = tempfile::tempdir_in(&root)?;
    prepare(app, &plan, stage.path(), job).await?;
    fs::write(
        stage.path().join("revision"),
        revision(plan.kind, plan.worker),
    )?;
    job.begin_commit()?;
    job.set(ComponentPhase::Applying);
    replace(&target, Some(stage.path()))
}

#[cfg(test)]
mod tests {
    use super::{fs, replace};
    #[test]
    fn failed_swap_preserves_previous_install() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("cuda");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("revision"), "old").unwrap();
        assert!(replace(&target, Some(&tmp.path().join("missing"))).is_err());
        assert_eq!(fs::read_to_string(target.join("revision")).unwrap(), "old");
        fs::rename(&target, target.with_extension("previous")).unwrap();
        super::restore(&target).unwrap();
        assert_eq!(fs::read_to_string(target.join("revision")).unwrap(), "old");
        replace(&target, None).unwrap();
        assert!(!target.exists());
    }
}

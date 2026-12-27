//! 诊断与前端日志的 IPC 边界：清单先行、用户选择位置后打包；前端异常转发进同一管道。
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read as _, Write as _},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Instant,
};

use serde::Serialize;
use specta::Type;
use tauri::Manager;
use uuid::Uuid;

use crate::logging::{FILE_PREFIX, LAST_PANIC, RETAIN_BYTES, log_dir};

const PANIC_BYTES: u64 = 4096;

#[derive(Default)]
pub(crate) struct DiagnosticsPreview(Mutex<Option<Snapshot>>);

struct Snapshot {
    id: Uuid,
    files: Vec<LogFile>,
    manifest: Vec<u8>,
}

struct LogFile {
    name: String,
    contents: Vec<u8>,
}

/// 诊断相关的稳定失败码；界面按码映射文案，不透出底层错误。
#[derive(Debug, Serialize, Type, thiserror::Error)]
pub(crate) enum DiagnosticsError {
    #[error("log directory unavailable")]
    Unavailable,
    #[error("diagnostics preview expired")]
    PreviewExpired,
    #[error("diagnostics write failed")]
    WriteFailed,
}

impl DiagnosticsError {
    fn report(self, started: Instant, stage: &'static str, io_kind: Option<io::ErrorKind>) -> Self {
        tracing::error!(
            event = "diagnostics_export_failed",
            stage,
            error_code = %self,
            ?io_kind,
            duration_ms = started.elapsed().as_millis() as u64,
        );
        self
    }
}

/// 清单里的一个日志文件：名称与大小，不含内容。
#[derive(Debug, Serialize, Type, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct DiagnosticsFileView {
    pub name: String,
    /// 文件大小；保留上限 32 MiB，i32 绰绰有余且为 specta 允许的安全整数。
    pub bytes: i32,
}

/// 导出前展示给用户的知情清单。
#[derive(Debug, Serialize, Type)]
pub(crate) struct DiagnosticsInventory {
    #[serde(rename = "previewId")]
    pub preview_id: String,
    pub files: Vec<DiagnosticsFileView>,
    pub has_last_panic: bool,
    /// 摘要项（应用版本、平台、schema 版本、引擎盘点条数等），人读文本。
    pub summary: Vec<String>,
}

#[derive(Debug, Serialize, Type)]
pub(crate) struct DiagnosticsExportResult {
    pub path: String,
    pub bytes: i32,
}

fn is_log_segment(name: &str) -> bool {
    name.strip_prefix(FILE_PREFIX)
        .and_then(|suffix| suffix.split_once('.'))
        .is_some_and(|(day, sequence)| {
            day.len() >= 10
                && sequence.len() >= 10
                && day.bytes().all(|byte| byte.is_ascii_digit())
                && sequence.bytes().all(|byte| byte.is_ascii_digit())
        })
}

fn open_log(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    if !metadata.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

fn snapshot_files(dir: &Path) -> io::Result<Vec<LogFile>> {
    let mut files = Vec::new();
    let mut remaining = RETAIN_BYTES;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name != LAST_PANIC && !is_log_segment(&name) {
            continue;
        }
        if !entry.file_type()?.is_file() {
            continue;
        }
        let file = match open_log(&entry.path()) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        let limit = if name == LAST_PANIC {
            PANIC_BYTES
        } else {
            remaining
        };
        let mut contents = Vec::new();
        file.take(limit + 1).read_to_end(&mut contents)?;
        let size = contents.len() as u64;
        if size > limit {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if name != LAST_PANIC {
            remaining -= size;
        }
        files.push(LogFile { name, contents });
    }
    // Show chronological log segments first regardless of the application name.
    files.sort_by(|a, b| (a.name == LAST_PANIC, &a.name).cmp(&(b.name == LAST_PANIC, &b.name)));
    Ok(files)
}

/// 固定本次预览对应的日志与摘要。预览只返回文件名和大小。
#[tauri::command]
#[specta::specta]
pub(crate) async fn diagnostics_inventory(
    app: tauri::AppHandle,
    preview: tauri::State<'_, DiagnosticsPreview>,
) -> Result<DiagnosticsInventory, DiagnosticsError> {
    let started = Instant::now();
    let dir = log_dir(&app)
        .ok_or_else(|| DiagnosticsError::Unavailable.report(started, "log_directory", None))?;
    let files = tauri::async_runtime::spawn_blocking(move || snapshot_files(&dir))
        .await
        .map_err(|_| DiagnosticsError::Unavailable.report(started, "inventory_worker", None))?
        .map_err(|error| {
            DiagnosticsError::Unavailable.report(started, "inventory", Some(error.kind()))
        })?;
    let manifest = manifest_json(&app).await;
    let summary = manifest_summary(&manifest);
    let manifest = serde_json::to_vec_pretty(&manifest)
        .map_err(|_| DiagnosticsError::WriteFailed.report(started, "manifest", None))?;
    let id = Uuid::new_v4();
    let inventory = DiagnosticsInventory {
        preview_id: id.to_string(),
        has_last_panic: files.iter().any(|file| file.name == LAST_PANIC),
        files: files
            .iter()
            .map(|file| DiagnosticsFileView {
                name: file.name.clone(),
                bytes: i32::try_from(file.contents.len()).unwrap_or(i32::MAX),
            })
            .collect(),
        summary,
    };
    *preview
        .0
        .lock()
        .map_err(|_| DiagnosticsError::Unavailable.report(started, "preview", None))? =
        Some(Snapshot {
            id,
            files,
            manifest,
        });
    Ok(inventory)
}

/// 打包用户刚确认的预览。旋转、追加或覆盖日志均不会更改包内容。
#[tauri::command]
#[specta::specta]
pub(crate) async fn diagnostics_export(
    preview: tauri::State<'_, DiagnosticsPreview>,
    destination: String,
    preview_id: String,
) -> Result<DiagnosticsExportResult, DiagnosticsError> {
    let started = Instant::now();
    let id = Uuid::parse_str(&preview_id).ok();
    let snapshot = {
        let mut current = preview
            .0
            .lock()
            .map_err(|_| DiagnosticsError::Unavailable.report(started, "preview", None))?;
        if current
            .as_ref()
            .is_some_and(|snapshot| Some(snapshot.id) == id)
        {
            current.take()
        } else {
            None
        }
    }
    .ok_or_else(|| DiagnosticsError::PreviewExpired.report(started, "preview", None))?;
    let destination = PathBuf::from(destination);
    tauri::async_runtime::spawn_blocking(move || {
        export_zip(&destination, &snapshot.files, &snapshot.manifest, started)
    })
    .await
    .map_err(|_| DiagnosticsError::WriteFailed.report(started, "export_worker", None))?
}

fn export_zip(
    destination: &Path,
    files: &[LogFile],
    manifest: &[u8],
    started: Instant,
) -> Result<DiagnosticsExportResult, DiagnosticsError> {
    let parent = destination
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temp = tempfile::NamedTempFile::new_in(parent).map_err(|error| {
        DiagnosticsError::WriteFailed.report(started, "create_temp", Some(error.kind()))
    })?;
    let mut zip = zip::ZipWriter::new(io::BufWriter::new(temp.as_file()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for file in files {
        zip.start_file(file.name.as_str(), options)
            .map_err(|_| DiagnosticsError::WriteFailed.report(started, "archive_entry", None))?;
        zip.write_all(&file.contents).map_err(|error| {
            DiagnosticsError::WriteFailed.report(started, "copy_log", Some(error.kind()))
        })?;
    }
    zip.start_file("manifest.json", options)
        .map_err(|_| DiagnosticsError::WriteFailed.report(started, "manifest_entry", None))?;
    zip.write_all(manifest).map_err(|error| {
        DiagnosticsError::WriteFailed.report(started, "write_manifest", Some(error.kind()))
    })?;
    {
        let mut writer = zip
            .finish()
            .map_err(|_| DiagnosticsError::WriteFailed.report(started, "finish_zip", None))?;
        writer.flush().map_err(|error| {
            DiagnosticsError::WriteFailed.report(started, "flush_zip", Some(error.kind()))
        })?;
    }
    temp.as_file().sync_all().map_err(|error| {
        DiagnosticsError::WriteFailed.report(started, "sync_zip", Some(error.kind()))
    })?;
    let bytes = temp
        .as_file()
        .metadata()
        .map_err(|error| {
            DiagnosticsError::WriteFailed.report(started, "stat_zip", Some(error.kind()))
        })?
        .len();
    temp.persist(destination).map_err(|error| {
        DiagnosticsError::WriteFailed.report(started, "publish_zip", Some(error.error.kind()))
    })?;
    tracing::info!(
        event = "diagnostics_exported",
        entries = files.len() + 1,
        bytes,
        duration_ms = started.elapsed().as_millis() as u64,
    );
    Ok(DiagnosticsExportResult {
        path: destination.display().to_string(),
        bytes: i32::try_from(bytes).unwrap_or(i32::MAX),
    })
}

/// 人读摘要行（清单 UI 展示用）。
fn manifest_summary(json: &serde_json::Value) -> Vec<String> {
    vec![
        format!("version: {}", json["version"].as_str().unwrap_or_default()),
        format!(
            "platform: {}",
            json["platform"].as_str().unwrap_or_default()
        ),
        format!("schema: {}", json["schema"]),
        format!(
            "engines: {}",
            json["engines"].as_array().map_or(0, Vec::len)
        ),
    ]
}

async fn manifest_json(app: &tauri::AppHandle) -> serde_json::Value {
    // 只记后端/模型/资源状态；路径与体积属于环境细节，不进摘要。
    let app_for_inventory = app.clone();
    let engines = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_inventory.try_state::<crate::engine::EngineState>()?;
        tauri::async_runtime::block_on(crate::engine::catalog::list_models(&state)).ok()
    })
    .await
    .ok()
    .flatten()
    .map(|models| {
        models
            .into_iter()
            .map(|model| {
                serde_json::json!({
                    "backend": model.backend,
                    "model": model.model,
                    "resource": format!("{:?}", model.resource),
                })
            })
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    let schema = match app.try_state::<sea_orm::DatabaseConnection>() {
        Some(db) => {
            use sea_orm::{ConnectionTrait, Statement};
            let db = db.inner().clone();
            tauri::async_runtime::spawn_blocking(move || {
                tauri::async_runtime::block_on(async move {
                    db.query_one_raw(Statement::from_string(
                        sea_orm::DbBackend::Sqlite,
                        "PRAGMA user_version",
                    ))
                    .await
                    .ok()
                    .flatten()
                    .and_then(|row| row.try_get::<i64>("", "user_version").ok())
                })
            })
            .await
            .ok()
            .flatten()
            .unwrap_or(0)
        }
        None => 0,
    };
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "platform": format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH),
        "schema": schema,
        "engines": engines,
        "generated_at": chrono_like_now(),
    })
}

/// 无 chrono 依赖的时间戳：Unix 秒足够 manifest 用途。
fn chrono_like_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or(0)
}

/// 前端只接受固定事件类别；任何未经信任的消息和堆栈都不进入日志。
#[tauri::command]
#[specta::specta]
pub(crate) async fn frontend_log(
    level: String,
    message: String,
    stack: Option<String>,
) -> Result<(), ()> {
    let _ = stack;
    let category = frontend_category(&message);
    match level.as_str() {
        "error" => tracing::error!(target: "frontend", event = "frontend_error", category),
        "warn" => tracing::warn!(target: "frontend", event = "frontend_warn", category),
        "info" => tracing::info!(target: "frontend", event = "frontend_info", category),
        _ => tracing::debug!(target: "frontend", event = "frontend_debug", category),
    }
    Ok(())
}

fn frontend_category(value: &str) -> &'static str {
    match value {
        "script_error" => "script_error",
        "unhandled_rejection" => "unhandled_rejection",
        "render_error" => "render_error",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn frontend_command_does_not_log_message_or_stack() {
        let (_guard, bytes) = crate::logging::capture();
        frontend_log(
            "error".into(),
            "私人正文 sk-secret".into(),
            Some("stack sk-secret".into()),
        )
        .await
        .unwrap();
        let output = String::from_utf8(bytes.lock().unwrap().clone()).unwrap();
        assert!(output.contains("frontend_error"));
        assert!(output.contains("other"));
        assert!(!output.contains("私人正文"));
        assert!(!output.contains("sk-secret"));
    }

    #[test]
    fn frontend_categories_never_preserve_untrusted_content() {
        assert_eq!(frontend_category("script_error"), "script_error");
        assert_eq!(frontend_category("正文样本 sk-secret"), "other");
        assert_eq!(frontend_category("render_error\nsecret"), "other");
    }

    #[test]
    fn inventory_only_picks_log_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("taletwill.log.v2.0000020768.0000000001"),
            "a",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("taletwill.log.v2.0000020767.0000000000"),
            "bb",
        )
        .unwrap();
        std::fs::write(dir.path().join("last_panic.v2.txt"), "panic").unwrap();
        std::fs::write(dir.path().join("unrelated.txt"), "x").unwrap();
        std::fs::write(
            dir.path().join("castglean.log.2026-11-11"),
            "old private data",
        )
        .unwrap();
        std::fs::write(dir.path().join("last_panic.txt"), "old private data").unwrap();
        let files = snapshot_files(dir.path()).unwrap();
        let names: Vec<_> = files.iter().map(|file| file.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "taletwill.log.v2.0000020767.0000000000",
                "taletwill.log.v2.0000020768.0000000001",
                "last_panic.v2.txt"
            ]
        );
        assert_eq!(files[0].contents.len(), 2);
    }

    #[test]
    fn export_uses_the_preview_after_segments_rotate_or_change() {
        let dir = tempfile::tempdir().unwrap();
        let name = "taletwill.log.v2.0000020768.0000000001";
        std::fs::write(dir.path().join(name), "previewed log").unwrap();
        std::fs::write(dir.path().join(LAST_PANIC), "previewed panic").unwrap();
        std::fs::write(dir.path().join("novel.txt"), "私人正文").unwrap();
        std::fs::write(dir.path().join("api-key.txt"), "sk-secret").unwrap();
        let files = snapshot_files(dir.path()).unwrap();

        std::fs::remove_file(dir.path().join(name)).unwrap();
        std::fs::write(dir.path().join(LAST_PANIC), "later panic").unwrap();
        std::fs::write(
            dir.path().join("taletwill.log.v2.0000020768.0000000002"),
            "later log",
        )
        .unwrap();
        let out = dir.path().join("diag.zip");
        export_zip(&out, &files, b"{}", Instant::now()).unwrap();
        let mut reader = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let names: Vec<_> = reader
            .file_names()
            .map(|name| name.expect("zip entry name").into_owned())
            .collect();
        assert_eq!(names, [name, LAST_PANIC, "manifest.json"]);
        let mut panic = String::new();
        reader
            .by_name(LAST_PANIC)
            .unwrap()
            .read_to_string(&mut panic)
            .unwrap();
        assert_eq!(panic, "previewed panic");
    }

    #[cfg(unix)]
    #[test]
    fn preview_does_not_follow_a_log_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let private = dir.path().join("private.txt");
        std::fs::write(&private, "private text").unwrap();
        let link = dir.path().join("taletwill.log.v2.0000020768.0000000001");
        std::os::unix::fs::symlink(private, &link).unwrap();
        assert!(snapshot_files(dir.path()).unwrap().is_empty());
        assert!(open_log(&link).is_err());
    }

    #[test]
    fn publication_failure_cleans_the_temporary_zip_and_logs_only_safe_fields() {
        let (_guard, logs) = crate::logging::capture();
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("private-export-location.zip");
        let files = [LogFile {
            name: LAST_PANIC.into(),
            contents: b"safe panic detail".to_vec(),
        }];
        export_zip(&out, &files, b"{}", Instant::now()).unwrap();
        std::fs::remove_file(&out).unwrap();
        std::fs::create_dir(&out).unwrap();
        assert!(matches!(
            export_zip(&out, &files, b"{}", Instant::now()),
            Err(DiagnosticsError::WriteFailed)
        ));
        assert!(out.is_dir());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        let logs = logs.lock().unwrap();
        let output = std::str::from_utf8(&logs).unwrap();
        assert!(output.contains("diagnostics_exported"));
        assert!(output.contains("diagnostics_export_failed"));
        assert!(output.contains("publish_zip"));
        assert_eq!(output.matches("duration_ms=").count(), 2);
        assert!(!output.contains("private-export-location"));
        assert!(!output.contains("safe panic detail"));
    }
}

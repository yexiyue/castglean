//! Byte-range responses for audio files already authorized by the caller.
use std::io::{Read, Seek, SeekFrom};
use tauri::http::{Request, Response, StatusCode};

type AudioReader = fn(&tauri::AppHandle, Request<Vec<u8>>) -> Response<Vec<u8>>;

/// Read authorized bytes off the UI thread. On macOS, deliver the entire Wry
/// response on the same run loop as stopURLSchemeTask. Otherwise cancellation
/// can race the check immediately before didReceiveData or didFinish.
pub(crate) fn dispatch(
    app: &tauri::AppHandle,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
    on_error: fn(&tauri::AppHandle, Option<uuid::Uuid>, u16),
    read: AudioReader,
) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let playback = request
            .uri()
            .query()
            .and_then(|query| query.strip_prefix("playback="))
            .and_then(|id| uuid::Uuid::parse_str(id).ok());
        let response = read(&app, request);
        if response.status().is_server_error() {
            on_error(&app, playback, response.status().as_u16());
        }
        let deliver = move || responder.respond(response);
        #[cfg(target_os = "macos")]
        if app.run_on_main_thread(deliver).is_err() {
            // Shutdown: never fall back to calling WebKit on the worker.
            tracing::debug!("audio response discarded after event loop shutdown");
        }
        #[cfg(not(target_os = "macos"))]
        deliver();
    });
}

pub(crate) fn error_response(status: u16) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() =
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    response
}

fn range(header: Option<&str>, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let Some(header) = header else {
        return Some((0, total - 1));
    };
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        return (suffix > 0).then_some((total.saturating_sub(suffix), total - 1));
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() {
        total - 1
    } else {
        end.parse::<u64>().ok()?.min(total - 1)
    };
    (start <= end && start < total).then_some((start, end))
}
/// Range-aware WAV response for an already authorized file. Shared by every
/// controlled audio protocol; callers resolve the opaque identity first.
pub(crate) fn serve(
    mut file: std::fs::File,
    request: &Request<Vec<u8>>,
) -> Result<Response<Vec<u8>>, u16> {
    if !matches!(request.method().as_str(), "GET" | "HEAD") {
        return Err(405);
    }
    let total = file.metadata().map_err(|_| 500u16)?.len();
    let requested = request
        .headers()
        .get("Range")
        .map(|s| s.to_str().unwrap_or("invalid"));
    let Some((start, end)) = range(requested, total) else {
        return Response::builder()
            .status(416)
            .header("Content-Range", format!("bytes */{total}"))
            .body(vec![])
            .map_err(|_| 500u16);
    };
    let mut body = vec![];
    if request.method() != "HEAD" {
        file.seek(SeekFrom::Start(start)).map_err(|_| 500u16)?;
        file.take(end - start + 1)
            .read_to_end(&mut body)
            .map_err(|_| 500u16)?;
    }
    let mut response = Response::builder()
        .status(if requested.is_some() { 206 } else { 200 })
        .header("Content-Type", "audio/wav")
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("Content-Length", (end - start + 1).to_string());
    if requested.is_some() {
        response = response.header("Content-Range", format!("bytes {start}-{end}/{total}"));
    }
    response.body(body).map_err(|_| 500u16)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges_reject_overflow_multiple_and_out_of_bounds() {
        assert_eq!(range(None, 100), Some((0, 99)));
        assert_eq!(range(Some("bytes=4-9"), 100), Some((4, 9)));
        assert_eq!(range(Some("bytes=-10"), 100), Some((90, 99)));
        assert_eq!(range(Some("bytes=90-"), 100), Some((90, 99)));
        for value in [
            "bytes=100-",
            "bytes=-0",
            "bytes=9-4",
            "bytes=0-1,3-4",
            "bytes=99999999999999999999999-",
        ] {
            assert!(range(Some(value), 100).is_none());
        }
    }
}

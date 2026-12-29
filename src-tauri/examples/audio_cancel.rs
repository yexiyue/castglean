//! Native WebKit regression. Run on macOS with cargo run --release --example audio_cancel.
//! No application state, model, TTS engine or analytics are initialized.
#[cfg(target_os = "macos")]
#[path = "../src/audio_protocol.rs"]
#[allow(dead_code)]
mod audio_protocol;

#[cfg(target_os = "macos")]
fn main() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tauri::{WebviewUrl, WebviewWindowBuilder, http::Response};

    static READS: AtomicUsize = AtomicUsize::new(0);
    static FAULTS: AtomicUsize = AtomicUsize::new(0);
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = "com.yexiyue.taletwill.audio-cancel-test".into();
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("chapter-audio", |ctx, request, responder| {
            match request.uri().path() {
                "/" => responder.respond(
                    Response::builder()
                        .header("Content-Type", "text/html")
                        .body(include_bytes!("audio_cancel.html").to_vec())
                        .unwrap(),
                ),
                "/done" => {
                    let count = READS.load(Ordering::Relaxed);
                    let faults = FAULTS.load(Ordering::Relaxed);
                    println!(
                        "Native audio requests served: {count}, correlated failures: {faults}"
                    );
                    ctx.app_handle()
                        .exit(if count > 500 && faults == 1 { 0 } else { 1 });
                }
                _ => audio_protocol::dispatch(
                    ctx.app_handle(),
                    request,
                    responder,
                    |_, playback, status| {
                        if status == 500 && playback == Some(uuid::Uuid::from_u128(1)) {
                            FAULTS.fetch_add(1, Ordering::Relaxed);
                        }
                    },
                    |_, request| {
                        if request.uri().path() == "/fault" {
                            return audio_protocol::error_response(500);
                        }
                        READS.fetch_add(1, Ordering::Relaxed);
                        Response::builder()
                            .header("Content-Type", "audio/wav")
                            .header("Cache-Control", "no-store")
                            .body(vec![42; 65536])
                            .unwrap()
                    },
                ),
            }
        })
        .setup(|app| {
            let url = WebviewUrl::External("chapter-audio://localhost/".parse()?);
            WebviewWindowBuilder::new(app, "audio-test", url)
                .visible(false)
                .build()?;
            std::thread::spawn(|| {
                std::thread::sleep(std::time::Duration::from_secs(60));
                eprintln!("WebKit did not finish the cancellation test");
                std::process::exit(2);
            });
            Ok(())
        })
        .run(context)
        .unwrap();
}

#[cfg(not(target_os = "macos"))]
fn main() {
    println!("This test requires macOS WebKit.");
}

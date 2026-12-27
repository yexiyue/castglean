#![deny(clippy::redundant_clone, clippy::await_holding_lock)]
#![cfg_attr(
    not(test),
    deny(clippy::unwrap_used, clippy::expect_used, clippy::panic)
)]

mod ai;
mod app_state;
mod atomic_json;
mod audio_protocol;
mod chapter_analysis;
mod chapter_audio;
mod database;
mod desktop_updates;
mod desktop_window;
mod diagnostics;
mod engine;
mod jobs;
mod llm;
mod logging;
mod novel_import;
mod project;
mod prosody;
mod request_registry;
mod setup;
mod storage;
mod telemetry;
mod timestamp;
mod tts_routing;
mod voice_binding;
mod voices;

use tauri::Manager;
use tauri_specta::{Builder as SpectaBuilder, ErrorHandlingMode, collect_commands};

/// 启动阶段计时（DEBUG 性能事件）；失败原样传回，由调用方决定处理。
fn stage<T, E>(name: &str, init: impl FnOnce() -> Result<T, E>) -> anyhow::Result<T>
where
    E: std::fmt::Display + Into<anyhow::Error>,
{
    let started = std::time::Instant::now();
    let outcome = init();
    tracing::debug!(
        target: "perf",
        event = "init_stage",
        stage = name,
        ok = outcome.is_ok(),
        duration_ms = started.elapsed().as_millis() as u64,
    );
    outcome.map_err(Into::into)
}

/// 集中注册 IPC 命令。独立成函数，供 `tests/specta_export.rs`
/// 在不启动应用的情况下导出 TypeScript bindings。
pub fn specta_builder() -> SpectaBuilder<tauri::Wry> {
    SpectaBuilder::new()
        // Throw 模式：生成的命令直接 throw，前端保持 try/catch 习惯，
        // 不引入 Result tuple 分支风格。
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            app_state::app_state_snapshot,
            app_state::book_audio::book_audio_settings,
            app_state::listening::listening_library,
            app_state::listening::listening_ahead,
            chapter_audio::cleanup::listening_storage_preview,
            chapter_audio::cleanup::listening_storage_clean,
            app_state::listening::listening_change,
            app_state::speech::style_analysis_mode,
            app_state::app_state_complete_onboarding,
            app_state::app_state_reset_onboarding,
            app_state::app_state_set_telemetry,
            telemetry::cloning::record_clone_listening,
            setup::setup_preflight,
            app_state::save_listening_bookmark,
            chapter_analysis::commands::chapter_analysis_result_target,
            chapter_analysis::commands::chapter_analysis_versions,
            chapter_analysis::commands::chapter_analysis_version_excerpt,
            chapter_analysis::commands::chapter_analysis_character_aliases,
            chapter_analysis::commands::chapter_analysis_character_usage,
            chapter_analysis::commands::chapter_analysis_character_edit,
            chapter_analysis::commands::chapter_analysis_candidate,
            chapter_analysis::commands::chapter_analysis_candidate_process,
            chapter_analysis::commands::chapter_analysis_edit,
            chapter_analysis::commands::chapter_analysis_issues,
            chapter_analysis::commands::chapter_analysis_progress,
            chapter_analysis::commands::chapter_analysis_job_diagnostics,
            chapter_analysis::commands::chapter_analysis_ai_review,
            chapter_analysis::commands::chapter_analysis_audition_text,
            chapter_analysis::commands::chapter_analysis_excerpt,
            chapter_analysis::commands::chapter_analysis_directory,
            chapter_analysis::commands::chapter_analysis_snapshot,
            chapter_analysis::commands::chapter_analysis_segments,
            chapter_analysis::commands::chapter_analysis_group_page,
            chapter_analysis::commands::chapter_analysis_characters,
            chapter_audio::commands::chapter_audio_arrangement_edit,
            chapter_audio::commands::chapter_audio_playback,
            chapter_audio::commands::chapter_audio_export,
            chapter_audio::commands::chapter_audio_export_status,
            chapter_audio::commands::chapter_audio_export_cancel,
            chapter_audio::commands::chapter_audio_export_reveal,
            chapter_audio::commands::chapter_audio_summaries,
            chapter_audio::commands::chapter_audio_check,
            chapter_audio::commands::chapter_group_voices,
            chapter_audio::commands::chapter_group_voice_edit,
            chapter_audio::commands::chapter_narration_styles,
            chapter_audio::commands::set_chapter_narration_style,
            chapter_audio::commands::chapter_audio_waveforms,
            chapter_audio::commands::chapter_audio_start,
            chapter_audio::batch::listening_batch_start,
            chapter_audio::batch::listening_batch_edit,
            chapter_audio::batch::listening_batch_status,
            chapter_audio::batch::listening_batch_resume,
            chapter_audio::batch::listening_batch_stop,
            chapter_audio::commands::chapter_audio_status,
            chapter_audio::commands::chapter_audio_next,
            chapter_audio::commands::chapter_audio_versions,
            chapter_audio::commands::chapter_audio_adopt,
            chapter_audio::commands::tts_retake_rating,
            chapter_audio::commands::tts_rate_retake,
            chapter_audio::commands::chapter_audio_reject,
            chapter_audio::commands::chapter_audio_active,
            chapter_audio::commands::chapter_audio_recent_tasks,
            chapter_audio::commands::chapter_audio_cancel,
            engine::cuda::cuda_runtime_status,
            engine::cuda::cuda_runtime_enable,
            voice_binding::commands::voice_binding_bindings,
            voice_binding::commands::voice_binding_edit,
            voice_binding::commands::voice_binding_usage,
            voice_binding::commands::voice_binding_references,
            voice_binding::commands::voice_binding_profiles,
            voice_binding::commands::voice_binding_profile_set,
            voice_binding::commands::voice_binding_gender_set,
            voice_binding::commands::voice_binding_age_set,
            voice_binding::commands::voice_binding_suggestion,
            voice_binding::commands::voice_binding_adopt_binding,
            voice_binding::commands::casting_preview_audio,
            voice_binding::commands::tts_casting_rating,
            voice_binding::commands::tts_rate_casting,
            voice_binding::comparison::tts_comparison_history,
            voice_binding::comparison::tts_comparison_create,
            voice_binding::comparison::tts_comparison_generate,
            voice_binding::comparison::tts_comparison_audio,
            voice_binding::comparison::tts_comparison_played,
            voice_binding::comparison::tts_comparison_vote,
            voice_binding::comparison::tts_comparison_rate,
            voice_binding::commands::casting_adopt_design,
            voice_binding::commands::voice_binding_adopt_profile,
            ai::commands::agent_session_create,
            ai::commands::agent_sessions,
            ai::commands::agent_remember_model,
            ai::commands::agent_queue,
            ai::commands::agent_queue_edit,
            ai::commands::agent_session_activity,
            ai::commands::agent_request_status,
            ai::commands::agent_history,
            ai::commands::agent_start,
            ai::commands::agent_cancel,
            ai::commands::agent_control,
            ai::commands::agent_fork,
            ai::commands::agent_subscribe,
            ai::commands::agent_acknowledge,
            ai::commands::agent_unsubscribe,
            novel_import::splitting::commands::split_proposal,
            novel_import::splitting::commands::split_adopt,
            novel_import::splitting::commands::split_discard,
            project::local::local_project_create,
            project::local::local_project_delete,
            project::local::local_project_snapshot,
            project::local::local_project_chapter_cleanup,
            project::local::local_project_list,
            project::local::local_project_edit,
            project::local::local_project_text,
            project::local::local_project_undo,
            novel_import::confirm::local_project_import,
            novel_import::selection::commands::local_source_select,
            novel_import::selection::commands::local_source_accept,
            novel_import::selection::commands::local_source_preview,
            novel_import::selection::commands::local_source_release,
            llm::commands::llm_snapshot,
            llm::commands::llm_update_connection,
            llm::commands::llm_delete_connection,
            llm::commands::llm_set_default,
            llm::commands::llm_list_remote_models,
            llm::commands::llm_probe,
            llm::commands::llm_cancel_probe,
            llm::commands::llm_cleanup_credentials,
            desktop_updates::desktop_update_status,
            desktop_updates::desktop_update_check,
            desktop_updates::desktop_update_download,
            desktop_updates::desktop_update_cancel,
            desktop_updates::desktop_update_intent,
            desktop_updates::desktop_update_request_install,
            desktop_updates::desktop_update_install,
            desktop_window::desktop_platform,
            desktop_window::window_close_context,
            desktop_window::confirm_window_close,
            diagnostics::frontend_log,
            diagnostics::diagnostics_inventory,
            diagnostics::diagnostics_export,
            voices::commands::list_library_voices,
            voices::analysis::analyze_library_voices,
            voices::commands::set_personal_casting,
            voices::official::official_voice_catalog,
            voices::official::official_voice_preview,
            voices::official::official_voice_packages,
            voices::official::cancel_official_voice_download,
            voices::commands::select_voice_packages,
            voices::commands::inspect_voice_packages,
            voices::commands::import_voice_entries,
            voices::commands::export_voice_entries,
            voices::commands::reveal_voice_export,
            voices::commands::voice_transfer_tasks,
            voices::commands::cancel_voice_transfer,
            voices::commands::dismiss_voice_transfer,
            voices::commands::release_voice_selection,
            engine::commands::list_models,
            engine::removal::has_model_residue,
            engine::removal::plan_model_removal,
            engine::removal::remove_model,
            tts_routing::policy::tts_recommend,
            tts_routing::cloning::recommend_clone_model,
            tts_routing::order::speech_model_order,
            tts_routing::order::speech_model_order_save,
            voices::studio::commands::voice_studio_snapshot,
            voices::studio::commands::start_voice_job,
            voices::studio::commands::cancel_voice_job,
            voices::studio::commands::dismiss_voice_job,
            voices::studio::recording::voice_input_devices,
            voices::studio::recording::start_voice_recording,
            voices::studio::recording::voice_recording_status,
            voices::studio::recording::end_voice_recording,
            voices::studio::editing::inspect_voice_clip,
            voices::studio::editing::voice_selection_peaks,
            voices::studio::editing::edit_voice_clip,
            voices::studio::batch::pick_voice_reference_audio,
            voices::studio::batch::cancel_voice_reference_import,
            voices::studio::commands::discard_voice_reference_audio,
            voices::studio::commands::transcribe_voice_reference_audio,
            voices::studio::commands::analyze_voice_reference_audio,
            voices::studio::commands::describe_voice_reference_audio,
            voices::studio::commands::create_voice_reference_candidate,
            voices::studio::commands::save_voice_candidate,
            voices::studio::versions::reference_set,
            voices::studio::versions::edit_reference_set,
            voices::studio::versions::preview_reference_version,
            voices::studio::versions::prepare_reference_version,
            voices::studio::versions::export_reference_version,
            voices::studio::favorites::list_clone_favorites,
            voices::studio::favorites::save_clone_favorite,
            voices::studio::favorites::play_clone_favorite,
            voices::studio::favorites::delete_clone_favorite,
            voices::studio::favorites::mark_clone_preview_played,
            voices::studio::commands::discard_voice_candidate,
            voices::studio::commands::voice_audio_lease,
            voices::studio::commands::voice_audio_waveform,
            voices::studio::commands::voice_reference_audio,
            voices::studio::commands::export_voice_audio,
            voices::studio::commands::rename_library_voice,
            voices::studio::commands::describe_library_voice,
            voices::studio::commands::delete_library_voice,
            engine::commands::subscribe_model_resources,
            engine::commands::unsubscribe_model_resources,
            engine::commands::open_model_cache,
            engine::commands::clear_application_cache,
            engine::commands::get_engine_settings,
            engine::commands::update_engine_settings,
            storage::storage_locations,
            engine::commands::prepare_model,
            engine::commands::model_preparation_plan,
            engine::commands::cancel_prepare,
            engine::commands::pause_prepare,
            engine::commands::verify_model,
            engine::commands::get_storage_status,
        ])
        .events(tauri_specta::collect_events![
            desktop_updates::DesktopUpdateChanged,
            desktop_updates::DesktopUpdateInstallRequested,
            desktop_window::WindowCloseRequested,
            voices::events::VoiceTransferEvent,
            voices::studio::StudioUpdate,
            chapter_audio::ChapterAudioUpdate,
            chapter_audio::ChapterNarrationStyleChanged,
            chapter_audio::batch::ListeningBatchRequested,
            chapter_audio::batch::ListeningBatchChanged,
            app_state::book_audio::BookAudioChanged,
            app_state::speech::StyleAnalysisModeChanged,
            tts_routing::TtsPreferencesChanged,
            ai::queue::MessageQueueChanged,
        ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let specta = specta_builder();

    let invoke_handler = specta.invoke_handler();
    let builder = tauri::Builder::default();
    #[cfg(all(debug_assertions, feature = "mcp-development"))]
    let builder = builder.plugin(
        tauri_plugin_mcp_bridge::Builder::new()
            .bind_address("127.0.0.1")
            .build(),
    );
    let builder = if desktop_updates::enabled() {
        builder.plugin(desktop_updates::plugin())
    } else {
        builder
    };
    let app = builder
        .register_asynchronous_uri_scheme_protocol("voice-audio", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(voices::studio::respond_audio(&app, request));
            });
        })
        .register_asynchronous_uri_scheme_protocol(
            "chapter-audio",
            |context, request, responder| {
                let app = context.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(chapter_audio::media::respond(&app, request));
                });
            },
        )
        .manage(desktop_window::WindowLifecycle::default())
        .manage(desktop_updates::UpdateState::default())
        .manage(engine::removal::Confirmations::default())
        .manage(desktop_updates::InstallGate::default())
        .manage(llm::commands::ProbeTasks::default())
        .manage(voice_binding::comparison::ComparisonState::default())
        .manage(diagnostics::DiagnosticsPreview::default())
        .manage(std::sync::Arc::new(ai::ecs::Controls::default()))
        .plugin(
            tauri_plugin_snap_layout::init()
                .button_id("window-maximize")
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            specta.mount_events(app);
            #[cfg(any(windows, target_os = "linux"))]
            app.manage(engine::cuda::State::default());
            // 日志最先初始化：后续所有阶段（含失败路径）都有地方可记。
            if let Err(error) = logging::init(app.handle()) {
                logging::startup_error(format_args!("logging initialization failed: {error}"));
            }
            let boot = std::time::Instant::now();
            let owner = stage("storage", || storage::init(app.handle())).and_then(|()| {
                stage("data_owner", || {
                    jobs::acquire_owner(&storage::data(app.handle()))
                })
            });
            let owner = match owner {
                Ok(owner) => owner,
                Err(error) => {
                    tracing::error!(event = "storage_init_failed", %error);
                    desktop_window::database_unavailable(app.handle());
                    return Ok(());
                }
            };
            if let Err(error) = stage("database", || database::init(app.handle())) {
                tracing::error!(event = "database_init_failed", %error);
                if let Some(unsupported) = error.downcast_ref::<database::UnsupportedSchema>() {
                    desktop_window::database_incompatible(app.handle(), owner, unsupported.version);
                } else {
                    desktop_window::database_unavailable(app.handle());
                }
                return Ok(());
            }
            stage("llm", || llm::init(app.handle()))?;
            stage("app_state", || app_state::init(app.handle()))?;
            telemetry::init(app.handle());
            stage("novel_import", || novel_import::init(app.handle()))?;
            stage("engine", || engine::init(app.handle()))?;
            stage("voices", || voices::init(app.handle()))?;
            tauri::async_runtime::spawn(voice_binding::comparison::reclaim(app.handle().clone()));
            stage("chapter_audio", || chapter_audio::init(app.handle()))?;
            stage("deletion_cleanup", || {
                project::recover_deletions(app.handle())
            })?;
            stage("jobs", || jobs::init(app.handle(), owner))?;
            stage("desktop_window", || desktop_window::init(app.handle()))?;
            desktop_updates::start(app.handle());
            let cold_start_ms = boot.elapsed().as_millis() as u64;
            telemetry::on_startup_complete(app.handle(), cold_start_ms);
            tracing::info!(event = "startup_complete", duration_ms = cold_start_ms);
            Ok(())
        })
        .invoke_handler(move |invoke| {
            // A hidden WebView may finish loading while the startup error dialog
            // is open. Do not dispatch commands into uninitialized host states.
            if invoke
                .message
                .webview()
                .try_state::<sea_orm::DatabaseConnection>()
                .is_none()
            {
                invoke.resolver.reject("local_data_unavailable");
                return true;
            }
            invoke_handler(invoke)
        })
        .on_window_event(desktop_window::on_window_event)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
                && let Some(state) = webview.try_state::<engine::EngineState>()
            {
                state.model_stream.disconnect(webview.label());
            }
        })
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(desktop_window::on_run_event),
        Err(error) => {
            logging::startup_error(format_args!(
                "error while building tauri application: {error}"
            ));
            std::process::exit(1);
        }
    }
}

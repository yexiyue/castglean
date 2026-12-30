//! LLM connections own credentials and model configuration, independently of speech resources.
pub(crate) mod commands;
mod config;
mod credentials;
mod listing;
mod providers;
#[cfg(test)]
#[path = "llm/tests/support.rs"]
pub(crate) mod test_support;
mod transport;
#[cfg(test)]
pub(crate) use transport::{BoundedHttp as TestHttp, exercise_projection};
mod types;

pub(crate) use config::LlmState;
pub(crate) use config::agent_support;
#[cfg(test)]
pub(crate) use providers::call_run as complete;
pub(crate) use providers::failure as provider_failure;
#[cfg(test)]
pub(crate) use providers::model_with_account as configured_model;
pub(crate) use providers::run_model;
pub(crate) use providers::{call, model};
use std::sync::Arc;
use tauri::Manager;
pub(crate) use transport::{RequestAccounting, WIRE_ACCOUNTING, WireAccounting};
pub(crate) use types::{LlmError, LlmModel, LlmProtocol, ModelSelection, ReasoningSetting};

pub(crate) fn init(app: &tauri::AppHandle) -> anyhow::Result<()> {
    let path = app.path().app_config_dir()?.join("llm-connections.json");
    app.manage(Arc::new(LlmState::open(
        path,
        Arc::new(credentials::SystemCredentials),
    )?));
    Ok(())
}

#[cfg(test)]
#[path = "llm/tests/connections.rs"]
mod tests;

//! Shared AI conversation contracts, independent of chapter-splitting business results.
pub(crate) const PROTOCOL_VERSION: i32 = 2;

pub(crate) mod assistant;
pub(crate) mod budget;
pub(crate) mod commands;
pub(crate) mod dispatch;
pub(crate) mod ecs;
#[cfg(test)]
#[path = "ai/tests/efficiency/experiment.rs"]
pub(crate) mod efficiency;
pub(crate) mod failure;
mod focus;
pub(crate) mod history;
pub(crate) mod hook;
pub(crate) mod interrupts;
mod listening;
pub(crate) mod messages;
pub(crate) mod output;
pub(crate) mod plan;
pub(crate) mod protocol;
pub(crate) mod queue;
pub(crate) mod runs;
mod service;
pub(crate) mod stream;
pub(crate) mod tasks;
#[cfg(test)]
#[path = "ai/tests/support.rs"]
mod test_support;
pub(crate) mod tool_input;
pub(crate) mod tools;
mod types;
pub(crate) use history::active_tasks;
#[cfg(test)]
pub(crate) use history::page as history_page;
pub(crate) use service::create as create_session;
#[cfg(test)]
pub(crate) use service::start as start_run;
pub(crate) use types::{
    AiError, Budget, Configuration, CreateSession, HistoryPage, Message, RunFailure, RunInfo,
    RunStatus, SessionCursor, SessionInfo, SessionPage, StartRun, Trigger, WorkspaceAction,
    WorkspaceContext,
};

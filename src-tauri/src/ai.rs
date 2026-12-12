//! Shared AI conversation contracts, independent of chapter-splitting business results.
pub(crate) const PROTOCOL_VERSION: i32 = 2;

pub(crate) mod assistant;
pub(crate) mod budget;
pub(crate) mod dispatch;
pub(crate) mod ecs;
#[cfg(test)]
pub(crate) mod efficiency;
pub(crate) mod failure;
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
mod test_support;
pub(crate) mod tool_input;
pub(crate) mod tools;
mod types;
pub(crate) use history::active_tasks;
pub(crate) use history::page as history_page;
#[cfg(test)]
pub(crate) use service::start as start_run;
pub(crate) use service::{
    create as create_session, replay as replay_request, run_configuration,
    start_analysis as start_analysis_run, start_desktop as start_desktop_run,
};
pub(crate) use types::{
    AiError, Budget, Configuration, CreateSession, HistoryPage, Message, RunFailure, RunInfo,
    RunStatus, SessionCursor, SessionInfo, SessionPage, StartRun, Trigger, WorkspaceAction,
    WorkspaceContext,
};

import type { AgentSubscriber, RunAgentParameters } from "@ag-ui/client";
import { DesktopAgent } from "./agent";

/**
 * The host sends lifecycle events followed by an authoritative transcript in
 * one frame. The SDK validates those events individually and awaits each
 * subscriber. Deliver the UI's synchronous lifecycle callbacks together with
 * their snapshot so React never commits an intermediate, partial transcript.
 * Other SDK subscribers still receive each event as it is applied.
 */
function transcriptSubscriber(
  ui: AgentSubscriber | undefined,
): AgentSubscriber | undefined {
  if (!ui) return undefined;
  const pending: Array<() => void> = [];
  function defer<T>(render?: (value: T) => unknown) {
    return (value: T) => {
      if (render) pending.push(() => render(value));
    };
  }
  function flush<T, R>(render?: (value: T) => R) {
    return (value: T) => {
      for (const renderEvent of pending.splice(0)) renderEvent();
      return render?.(value);
    };
  }
  const runError = flush(ui.onRunErrorEvent);
  return {
    ...ui,
    onTextMessageStartEvent: defer(ui.onTextMessageStartEvent),
    onTextMessageEndEvent: defer(ui.onTextMessageEndEvent),
    onToolCallStartEvent: defer(ui.onToolCallStartEvent),
    onToolCallArgsEvent: defer(ui.onToolCallArgsEvent),
    onToolCallEndEvent: defer(ui.onToolCallEndEvent),
    onToolCallResultEvent: defer(ui.onToolCallResultEvent),
    onSubagentStartedEvent: defer(ui.onSubagentStartedEvent),
    onSubagentFinishedEvent: defer(ui.onSubagentFinishedEvent),
    onSubagentErrorEvent: defer(ui.onSubagentErrorEvent),
    onMessagesSnapshotEvent: flush(ui.onMessagesSnapshotEvent),
    onRunFinishedEvent: flush(ui.onRunFinishedEvent),
    // The UI adapter copies code to its Error, even when replaying history.
    onRunErrorEvent: (params) =>
      runError({
        ...params,
        event: { ...params.event, code: DesktopTranscriptAgent.hostRunError },
      }),
    onRunFailed: flush(ui.onRunFailed),
    onRunFinalized: flush(ui.onRunFinalized),
  };
}

/** Presentation adapter for useAgUiRuntime's read-only event subscriber. */
export class DesktopTranscriptAgent extends DesktopAgent {
  static readonly hostRunError = "host_run_error";

  override runAgent(input?: RunAgentParameters, ui?: AgentSubscriber) {
    return super.runAgent(input, transcriptSubscriber(ui));
  }

  override connectAgent(input?: RunAgentParameters, ui?: AgentSubscriber) {
    return super.connectAgent(input, transcriptSubscriber(ui));
  }
}

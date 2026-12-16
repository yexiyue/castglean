import type { Message, RunAgentInput } from "@ag-ui/core";
import {
  type AiError,
  commands,
  type RunInfo,
  type SelectionAttributionTarget,
} from "../bindings";
import type { AgentStart, PendingAiStarts } from "./pending-starts";

export type ModelBinding = Omit<AgentStart, "input">;
export type MessageAction = "message" | "analyze" | "cast" | "listen";
export type Intent = {
  action: MessageAction | "retry";
  selection?: SelectionAttributionTarget;
};
export type Recovery = "check" | "retry" | "abandon";

export type RequestOptions = {
  sessionId: string;
  binding: () => ModelBinding | null;
  revision: () => Promise<number>;
  ensureSession: (text: string) => Promise<void>;
  failureText: () => string;
  pending: PendingAiStarts;
  start?: (request: AgentStart) => Promise<RunInfo>;
  isCurrent?: () => boolean;
};

export class AiRequestError extends Error {
  sessionId?: string;
  readonly detail: AiError | null;
  constructor(message: string, detail: unknown) {
    super(message);
    const known: string[] = [
      "invalid_request",
      "not_found",
      "conflict",
      "busy",
      "configuration_changed",
      "configuration_unavailable",
      "budget_exhausted",
      "storage_failed",
    ];
    this.detail =
      typeof detail === "string" && known.includes(detail)
        ? (detail as AiError)
        : null;
  }
}

export function lastUserMessage(messages: Message[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user") continue;
    if (typeof message.content !== "string") return;
    return { id: message.id, role: message.role, content: message.content };
  }
}

function emptyInput(threadId: string, runId: string): RunAgentInput {
  return {
    threadId,
    runId,
    protocolVersion: "1.0",
    messages: [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  };
}

/** The host owns the transcript, tool definitions and system state. */
function turnInput(
  input: RunAgentInput,
  run: RunInfo | null,
  { action, selection }: Intent,
): RunAgentInput {
  const forwardedProps: Record<string, string> = {};
  if (action === "retry" && run) forwardedProps.retryRunId = run.id;
  else if (
    !selection &&
    action === "message" &&
    run &&
    ["waiting_for_input", "interrupted"].includes(run.status)
  )
    forwardedProps.continueRunId = run.id;
  const resume = input.resume?.length ? input.resume : undefined;
  const message =
    resume || forwardedProps.retryRunId
      ? undefined
      : lastUserMessage(input.messages);
  return {
    ...emptyInput(input.threadId, input.runId),
    messages: message ? [message] : [],
    forwardedProps,
    ...(resume ? { resume } : {}),
  };
}

function turnContext(
  context: ModelBinding["workspaceContext"],
  intent: Intent,
) {
  if (!context) return null;
  const { audition, ...base } = context;
  const { action, selection } = intent;
  const task =
    action === "retry" || action === "message" ? context.action : action;
  const includePassage =
    audition &&
    !selection &&
    action !== "retry" &&
    (task === "auto" || task === "cast");
  return {
    ...base,
    action: task,
    ...(selection && { chapterId: selection.source.chapterId, selection }),
    ...(task === "cast" && { chapterId: null }),
    ...(includePassage && { audition }),
  };
}

/** A start may have committed even when the IPC reply was lost. Only an
 * explicit recovery action may send the same frozen request again. */
export class AgentRequests {
  constructor(private readonly options: RequestOptions) {}

  private binding() {
    const { sessionId, pending, failureText } = this.options;
    if (pending.get(sessionId)) throw new AiRequestError(failureText(), "busy");
    const binding = this.options.binding();
    if (!binding) throw new AiRequestError(failureText(), null);
    return binding;
  }

  private async dispatch(request: AgentStart): Promise<RunInfo> {
    try {
      return await (this.options.start ?? commands.agentStart)(request);
    } catch (error) {
      const accepted = await commands
        .agentRequestStatus(request)
        .catch(() => null);
      if (!accepted)
        throw new AiRequestError(this.options.failureText(), error);
      return accepted;
    }
  }

  async start(
    input: RunAgentInput,
    run: RunInfo | null,
    intent: Intent,
    closed: () => boolean,
  ) {
    if (input.threadId !== this.options.sessionId)
      throw new AiRequestError(this.options.failureText(), "invalid_request");
    const binding = this.binding();
    const request = {
      ...binding,
      input: turnInput(input, run, intent),
      workspaceContext: turnContext(binding.workspaceContext, intent),
    };
    return this.accept(request, closed);
  }

  async compact() {
    return this.accept({
      ...this.binding(),
      workspaceContext: { action: "compact", chapterId: null },
      input: {
        ...emptyInput(this.options.sessionId, crypto.randomUUID()),
        forwardedProps: { compact: true },
      },
    });
  }

  private async accept(request: AgentStart, closed?: () => boolean) {
    const { pending, failureText, isCurrent } = this.options;
    request.expectedProjectRevision = await this.options.revision();
    const stale = () => closed?.() || isCurrent?.() === false;
    if (stale()) throw new AiRequestError(failureText(), null);
    if (request.workspaceContext?.action !== "compact") {
      await this.options.ensureSession(
        lastUserMessage(request.input.messages)?.content ?? "",
      );
      if (stale()) throw new AiRequestError(failureText(), null);
    }
    if (!pending.begin(request))
      throw new AiRequestError(failureText(), "busy");
    try {
      const run = await this.dispatch(request);
      pending.resolve(request);
      return run;
    } catch (error) {
      // dispatch already tried the host status lookup. Only now can the
      // caller meaningfully check or recover the original request.
      pending.unconfirmed(request);
      throw error;
    }
  }

  async recover(action: Recovery) {
    const { pending, sessionId, isCurrent } = this.options;
    const request = pending.get(sessionId);
    if (!request || pending.status(sessionId) !== "unconfirmed") return;
    const accepted = await commands.agentRequestStatus(request);
    if (isCurrent?.() === false || pending.get(sessionId) !== request) return;
    if (!accepted && action === "check") return "missing";
    if (!accepted && action === "retry") await this.dispatch(request);
    if (pending.get(sessionId) !== request) return;
    const outcome = accepted || action === "retry" ? "accepted" : "abandoned";
    pending.resolve(request, outcome);
    return outcome;
  }
}

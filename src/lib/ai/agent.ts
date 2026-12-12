import { AbstractAgent } from "@ag-ui/client";
import type { BaseEvent, Message, RunAgentInput } from "@ag-ui/core";
import { Channel } from "@tauri-apps/api/core";
import { Observable } from "rxjs";
import {
  type AgentFrame,
  type AgentFrame_Serialize,
  type AgentPage_Serialize as AgentPage,
  commands,
  type RunInfo,
} from "../bindings";
import {
  AgentHistory,
  type SubagentDeclaration,
  snapshotMessages,
} from "./history";
import {
  AgentRequests,
  AiRequestError,
  type Intent,
  lastUserMessage,
  type RequestOptions,
} from "./requests";

export function activeRun(run: RunInfo | null | undefined): boolean {
  return !!run && ["queued", "running", "cancelling"].includes(run.status);
}

export class AiSubscriptionError extends AiRequestError {}

/** Fold the host's ordered records into one reply and its nested transcripts. */
export const HOST_RUNTIME_OPTIONS = {
  joinAdjacentAssistantMessages: true,
  joinStrategy: "concat-content",
} as const;

type Options = RequestOptions & {
  onPage: (page: AgentPage) => void;
  onResync: () => void;
  onStopError?: (error: unknown) => void;
};

/** IPC agent: observable teardown only detaches. Explicit stop is a separate command. */
export class DesktopAgent extends AbstractAgent {
  readonly requests: AgentRequests;
  private readonly history = new AgentHistory();
  private publishHistory: ((page: AgentPage) => void) | undefined;
  private detach: (() => void) | undefined;
  private starting: Promise<RunInfo> | undefined;
  private submission:
    | {
        intent: Intent;
        resolve: (run: RunInfo) => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  private stopRequested = false;
  private cancelling: { id: string; promise: Promise<RunInfo> } | undefined;
  constructor(private readonly options: Options) {
    super({ threadId: options.sessionId });
    this.requests = new AgentRequests(options);
  }
  snapshot() {
    return this.history.page;
  }
  lastPrompt() {
    return (
      lastUserMessage((this.history.page?.messages ?? []) as Message[])
        ?.content ?? ""
    );
  }
  restore(page: AgentPage) {
    if (
      page.session.id !== this.threadId ||
      page.session.sequence < (this.history.page?.session.sequence ?? 0)
    )
      return null;
    const merged = this.history.update(page);
    this.showHistory(merged);
    return merged;
  }
  private showHistory(page: AgentPage) {
    this.setMessages(page.messages as Message[]);
    this.options.onPage(page);
  }
  close() {
    const detach = this.detach;
    this.detach = undefined;
    detach?.();
  }

  /** Runtime append is fire-and-forget; the composer waits for host acceptance. */
  submit(
    append: () => void | Promise<void>,
    intent: Intent = { action: "message" },
  ): Promise<RunInfo> {
    if (this.submission || this.starting)
      return Promise.reject(
        new AiRequestError(this.options.failureText(), "busy"),
      );
    return new Promise((resolve, reject) => {
      this.stopRequested = false;
      this.submission = { intent, resolve, reject };
      try {
        const submission = this.submission;
        const result = append();
        if (result)
          void result.catch((error) => {
            if (this.submission === submission) {
              this.submission = undefined;
              reject(error);
            }
          });
      } catch (error) {
        this.submission = undefined;
        reject(error);
      }
    });
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable((subscriber) => {
      let detach: (() => void) | undefined;
      let closed = false;
      const submission = this.submission;
      this.submission = undefined;
      const start = this.requests.start(
        input,
        this.history.page?.run ?? null,
        submission?.intent ?? { action: "message" },
        () => closed,
      );
      this.starting = start;
      void start
        .then((run) => {
          submission?.resolve(run);
          if (!closed) detach = this.listen(subscriber);
          if (this.stopRequested)
            void this.cancel(run.id).catch((error) =>
              this.options.onStopError?.(error),
            );
        })
        .catch((error) => {
          const failure =
            error instanceof AiRequestError
              ? error
              : new AiRequestError(this.options.failureText(), error);
          failure.sessionId = this.threadId;
          submission?.reject(failure);
          if (!closed) subscriber.error(failure);
        })
        .finally(() => {
          if (this.starting === start) this.starting = undefined;
        });
      return () => {
        closed = true;
        detach?.();
      };
    });
  }

  protected override connect(): Observable<BaseEvent> {
    return new Observable((subscriber) => this.listen(subscriber));
  }

  private listen(subscriber: {
    next: (event: BaseEvent) => void;
    error: (error: unknown) => void;
    complete: () => void;
  }) {
    this.close();
    const subscription = crypto.randomUUID();
    let closed = false;
    let cursor: number | undefined;
    const announcedChildren = new Set<string>();
    const detach = () => {
      if (closed) return;
      closed = true;
      this.publishHistory = undefined;
      void commands
        .agentUnsubscribe(this.threadId, subscription)
        .catch(() => {});
    };
    this.detach = detach;
    const publishHistory = (page: AgentPage) => {
      // A child's start and terminal declarations belong to the same replay.
      const unseen = (page.declarations as SubagentDeclaration[]).filter(
        (event) => !announcedChildren.has(event.subagentRunId),
      );
      for (const declaration of unseen) {
        announcedChildren.add(declaration.subagentRunId);
        subscriber.next(declaration);
      }
      subscriber.next({
        type: "MESSAGES_SNAPSHOT",
        messages: snapshotMessages(page),
      } as BaseEvent);
    };
    this.publishHistory = publishHistory;
    const channel = new Channel<AgentFrame>((payload) => {
      // Specta treats channel parameters as command inputs. Each delivered frame
      // is an output serialized by the host, just like agentHistory.
      const frame = payload as AgentFrame_Serialize;
      if (closed) return;
      if (
        frame.type === "reset" ||
        frame.page.session.id !== this.threadId ||
        frame.page.session.sequence <
          (this.history.page?.session.sequence ?? 0) ||
        (cursor !== undefined && frame.cursor !== cursor + 1)
      ) {
        detach();
        // Transport loss is not a terminal run event. Completing now would
        // briefly settle every open step while the host history is loading.
        this.detach = () => subscriber.complete();
        this.options.onResync();
        return;
      }
      cursor = frame.cursor;
      const page = this.history.update(frame.page);
      this.options.onPage(page);
      for (const value of frame.events) {
        const event = value as BaseEvent;
        if (event.type === "SUBAGENT_STARTED" && "subagentRunId" in event)
          announcedChildren.add(String(event.subagentRunId));
        if (event.type === "MESSAGES_SNAPSHOT") publishHistory(page);
        else subscriber.next(event);
      }
      void commands
        .agentAcknowledge(this.threadId, subscription, frame.cursor)
        .catch(() => {});
      if (!activeRun(page.run)) {
        subscriber.complete();
        detach();
      }
    });
    void commands
      .agentSubscribe(
        this.threadId,
        subscription,
        this.history.page?.session.sequence ?? 0,
        channel,
      )
      .then(() => {
        if (closed)
          void commands
            .agentUnsubscribe(this.threadId, subscription)
            .catch(() => {});
      })
      .catch((error) => {
        if (!closed) {
          const failure = new AiSubscriptionError(
            this.options.failureText(),
            error,
          );
          failure.sessionId = this.threadId;
          subscriber.error(failure);
        }
        detach();
      });
    return detach;
  }

  async loadOlder(replay?: (page: AgentPage) => Promise<void> | void) {
    const page = await this.history.loadOlder((before) =>
      commands.agentHistory(this.threadId, before, 20),
    );
    if (!page) return false;
    this.showHistory(page);
    // Publish to the active observer without resetting its live reply. An idle
    // thread replays through the same host protocol as opening its history.
    await (this.publishHistory ?? replay)?.(page);
    return true;
  }

  private cancel(id: string): Promise<RunInfo> {
    if (this.cancelling?.id !== id) {
      const promise = commands.agentCancel(id).catch((error) => {
        if (this.cancelling?.id === id) this.cancelling = undefined;
        throw error;
      });
      this.cancelling = { id, promise };
    }
    return this.cancelling.promise;
  }

  async stop() {
    this.stopRequested = true;
    const run = this.starting ? await this.starting : this.history.page?.run;
    if (run && activeRun(run)) await this.cancel(run.id);
  }
}

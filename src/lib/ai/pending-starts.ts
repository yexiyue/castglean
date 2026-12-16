import type { RunAgentInput } from "@ag-ui/core";
import type { AgentRequest_Deserialize as AgentRequest } from "../bindings";
export type AgentStart = Omit<AgentRequest, "input"> & { input: RunAgentInput };
type Outcome = "accepted" | "abandoned";
type Pending = { request: AgentStart; phase: "sending" | "unconfirmed" };

/** Desktop-session lifetime: one unresolved start per assistant session. */
export class PendingAiStarts {
  private readonly requests = new Map<string, Pending>();
  private readonly recovered = new Map<string, Outcome>();
  private readonly listeners = new Set<() => void>();
  private readonly beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private notify() {
    for (const listener of this.listeners) listener();
  }
  status(sessionId: string) {
    return this.requests.get(sessionId)?.phase ?? this.recovered.get(sessionId);
  }
  get(sessionId: string): AgentStart | undefined {
    return this.requests.get(sessionId)?.request;
  }

  begin(request: AgentStart): boolean {
    if (this.requests.has(request.input.threadId)) return false;
    if (
      this.requests.size === 0 &&
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    )
      window.addEventListener("beforeunload", this.beforeUnload);
    this.requests.set(request.input.threadId, {
      request: structuredClone(request),
      phase: "sending",
    });
    this.notify();
    return true;
  }

  unconfirmed(request: AgentStart) {
    const entry = this.requests.get(request.input.threadId);
    if (entry?.request.input.runId !== request.input.runId) return;
    entry.phase = "unconfirmed";
    this.notify();
  }

  resolve(request: AgentStart, outcome?: Outcome): void {
    if (this.get(request.input.threadId)?.input.runId === request.input.runId) {
      this.requests.delete(request.input.threadId);
      if (outcome) this.recovered.set(request.input.threadId, outcome);
      if (
        this.requests.size === 0 &&
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      )
        window.removeEventListener("beforeunload", this.beforeUnload);
      this.notify();
    }
  }

  hasPending(): boolean {
    return this.requests.size > 0;
  }

  acknowledge(sessionId: string): void {
    if (this.recovered.delete(sessionId)) this.notify();
  }
}

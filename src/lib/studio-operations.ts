import type {
  BindingTarget,
  CloneEntry,
  commands,
  StagedReferenceAudio,
  StudioJob,
  StudioRequest_Deserialize,
  StudioSnapshot_Serialize,
  VoiceSelection,
} from "./bindings";
import { ClonePreviews, type PreviewOptions } from "./clone-preview";
import { currentCloneEpoch } from "./telemetry";
export type DesignOrigin = { projectId: string; target: BindingTarget };

export function auditionIdentity(voice: VoiceSelection, fixedModel?: string) {
  return JSON.stringify([voice, fixedModel ?? null]);
}

export function clearAuditionDraft(
  values: Record<string, unknown>,
  registry: StudioOperationRegistry,
  identity: string,
) {
  delete values[`audition:${identity}`];
  delete values[`auditionBaseline:${identity}`];
  registry.setDraftDirty(identity, false);
}

type Host = {
  startVoiceJob: (
    key: string,
    request: StudioRequest_Deserialize,
  ) => Promise<number>;
  voiceStudioSnapshot: () => Promise<StudioSnapshot_Serialize>;
  createVoiceReferenceCandidate: (
    confirmed: boolean,
    key: string,
    audio: string,
    name: string,
    description: string,
    transcript: string,
  ) => Promise<string>;
  saveVoiceCandidate: typeof commands.saveVoiceCandidate;
  discardVoiceCandidate: (id: string) => Promise<unknown>;
};
/** Deterministic host rejections that belong inline rather than in cross-route recovery. */
const DETERMINISTIC_CANDIDATE_ERRORS = new Set([
  "voice description is required",
  "candidate is busy",
  "unknown candidate",
]);

function isDeterministicCandidateError(cause: unknown): boolean {
  return typeof cause === "string" && DETERMINISTIC_CANDIDATE_ERRORS.has(cause);
}

export type CandidateMutation = {
  id: string;
  name: string;
  action: "save" | "remove";
  entry?: CloneEntry;
  phase: "write" | "read";
  busy: boolean;
  recovering: boolean;
  failed: boolean;
  checked: boolean;
  current: "missing" | "saved" | "unsaved" | null;
  onRemoved?: () => void;
};
type ReferenceOperation = {
  source: "file" | "mic";
  confirmed: boolean;
  key: string;
  audio: string;
  name: string;
  description: string;
  transcript: string;
  phase: "create" | "read";
  busy: boolean;
  recovering: boolean;
  failed: boolean;
  missing: boolean;
  candidateId: string | null;
};
export type StudioOperation = {
  preview?: { options: PreviewOptions; time: number; epoch: number | null };
  identity: string;
  key: string;
  request: StudioRequest_Deserialize;
  phase: "start" | "read";
  busy: boolean;
  recovering: boolean;
  failed: boolean;
  startError: "retired" | "limit" | "unknown" | null;
  abandonFailed: boolean;
  missing: boolean;
  jobId: number | null;
  origin: DesignOrigin | null;
  scope?: string;
};

export function canRetryStudioOperation(operation: StudioOperation): boolean {
  return (
    !operation.busy &&
    operation.startError !== "retired" &&
    operation.startError !== "limit"
  );
}

export function canAbandonStudioOperation(operation: StudioOperation): boolean {
  return !operation.busy && (operation.phase === "start" || operation.missing);
}

/** Pending submissions survive route unmounts; the host owns jobs and audio. */
export class StudioOperationRegistry {
  readonly previews = new ClonePreviews();
  readonly entries = new Map<string, StudioOperation>();
  readonly candidates = new Map<string, CandidateMutation>();
  private jobScopes = new Map<number, string>();
  private jobOrigins = new Map<number, DesignOrigin>();
  private candidateOrigins = new Map<string, DesignOrigin>();
  reference: ReferenceOperation | null = null;
  stagedReference: StagedReferenceAudio | null = null;
  latestReferenceId: string | null = null;
  private dirtyDrafts = new Set<string>();
  completion = 0;
  private version = 0;
  private listeners = new Set<() => void>();
  private guardingUnload = false;
  private host: Host;
  private makeId: () => string;
  private onCandidateAbsent: (id: string) => void;
  private beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  constructor(
    host: Host,
    makeId = () => crypto.randomUUID(),
    onCandidateAbsent: (id: string) => void = () => {},
  ) {
    this.host = host;
    this.makeId = makeId;
    this.onCandidateAbsent = onCandidateAbsent;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.version;
  hasPending = () =>
    this.entries.size > 0 ||
    this.candidates.size > 0 ||
    !!this.stagedReference ||
    !!this.reference ||
    this.dirtyDrafts.size > 0;
  setDraftDirty(identity: string, dirty: boolean) {
    if (this.dirtyDrafts.has(identity) === dirty) return;
    if (dirty) this.dirtyDrafts.add(identity);
    else this.dirtyDrafts.delete(identity);
    this.notify();
  }
  setStagedReference(audio: StagedReferenceAudio | null) {
    this.stagedReference = audio;
    this.notify();
  }
  private notify() {
    if (
      typeof window !== "undefined" &&
      this.hasPending() !== this.guardingUnload
    ) {
      this.guardingUnload = this.hasPending();
      if (this.guardingUnload)
        window.addEventListener("beforeunload", this.beforeUnload);
      else window.removeEventListener("beforeunload", this.beforeUnload);
    }
    this.version++;
    for (const listener of this.listeners) listener();
  }
  scopeForJob = (id: number) => this.jobScopes.get(id);
  originForJob = (id: number) => this.jobOrigins.get(id) ?? null;
  originForCandidate = (id: string) => this.candidateOrigins.get(id) ?? null;
  hasCandidateAudition = (id: string) =>
    Array.from(this.entries.values()).some(
      (op) =>
        op.request.kind === "audition" &&
        op.request.voice.kind === "candidate" &&
        op.request.voice.id === id,
    );
  rememberJobs(jobs: StudioJob[]) {
    for (const job of jobs) {
      this.previews.observe(job);
      const origin = this.jobOrigins.get(job.id);
      if (origin && job.candidate)
        this.candidateOrigins.set(job.candidate, origin);
    }
  }
  async start(
    identity: string,
    request: StudioRequest_Deserialize,
    origin: DesignOrigin | null = null,
    scope?: string,
    preview?: PreviewOptions,
  ) {
    if (
      this.entries.has(identity) ||
      (request.kind === "audition" &&
        request.voice.kind === "candidate" &&
        this.candidates.has(request.voice.id))
    )
      return false;
    this.entries.set(identity, {
      preview: preview
        ? {
            options: preview,
            time: performance.now(),
            epoch: currentCloneEpoch(),
          }
        : undefined,
      identity,
      key: this.makeId(),
      request: structuredClone(request),
      phase: "start",
      busy: false,
      recovering: false,
      failed: false,
      startError: null,
      abandonFailed: false,
      missing: false,
      jobId: null,
      origin: origin ? structuredClone(origin) : null,
      scope,
    });
    this.notify();
    await this.resume(identity);
    return !this.entries.has(identity);
  }
  async startReference(
    confirmed: boolean,
    audio: string,
    name: string,
    description: string,
    transcript: string,
    source: "file" | "mic" = "file",
  ) {
    if (this.reference || !confirmed) return false;
    this.reference = {
      source,
      confirmed,
      key: this.makeId(),
      audio,
      name,
      description,
      transcript,
      phase: "create",
      busy: false,
      recovering: false,
      failed: false,
      missing: false,
      candidateId: null,
    };
    this.notify();
    return this.resumeReference();
  }
  async startCandidate(
    id: string,
    name: string,
    action: "save" | "remove",
    onRemoved?: () => void,
    entry?: CloneEntry,
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.candidates.has(id) || this.hasCandidateAudition(id))
      return { ok: false };
    this.candidates.set(id, {
      id,
      name,
      action,
      entry,
      phase: "write",
      busy: false,
      recovering: false,
      failed: false,
      checked: false,
      current: null,
      onRemoved,
    });
    this.notify();
    const error = await this.resumeCandidate(id);
    return { ok: !error && !this.candidates.has(id), error };
  }
  async resumeCandidate(id: string): Promise<string | undefined> {
    const op = this.candidates.get(id);
    if (
      !op ||
      op.busy ||
      (op.failed &&
        op.phase === "write" &&
        (!op.checked || op.current === "missing"))
    )
      return undefined;
    op.busy = true;
    op.failed = false;
    op.checked = false;
    this.notify();
    try {
      if (op.phase === "write") {
        if (op.action === "save")
          await this.host.saveVoiceCandidate(
            id,
            op.entry ?? null,
            this.previews.saveFacts(id),
          );
        else await this.host.discardVoiceCandidate(id);
        op.phase = "read";
        this.notify();
      }
      const snapshot = await this.host.voiceStudioSnapshot();
      const candidate = snapshot.candidates.find((entry) => entry.id === id);
      if (op.action === "save" ? !candidate?.saved_id : !!candidate) {
        op.current = !candidate
          ? "missing"
          : candidate.saved_id
            ? "saved"
            : "unsaved";
        op.checked = true;
        op.failed = true;
        op.recovering = true;
        return undefined;
      }
      this.candidates.delete(id);
      this.previews.complete(id, op.action === "save");
      if (op.action === "remove") {
        this.previews.forget(id);
        this.onCandidateAbsent(id);
        op.onRemoved?.();
      }
      this.completion++;
      return undefined;
    } catch (cause) {
      if (op.phase === "write" && isDeterministicCandidateError(cause)) {
        this.candidates.delete(id);
        return String(cause);
      }
      op.failed = true;
      op.recovering = true;
      return undefined;
    } finally {
      op.busy = false;
      this.notify();
    }
  }
  async checkCandidate(id: string) {
    const op = this.candidates.get(id);
    if (!op || op.busy) return;
    op.busy = true;
    op.checked = false;
    this.notify();
    try {
      const snapshot = await this.host.voiceStudioSnapshot();
      const candidate = snapshot.candidates.find((entry) => entry.id === id);
      op.current = !candidate
        ? "missing"
        : candidate.saved_id
          ? "saved"
          : "unsaved";
      op.checked = true;
    } catch {
      op.failed = true;
    } finally {
      op.busy = false;
      this.notify();
    }
  }
  stopCandidateRecovery(id: string) {
    const op = this.candidates.get(id);
    if (!op || op.busy || !op.checked) return;
    this.candidates.delete(id);
    if (op.current === "saved") this.previews.complete(id, true);
    if (op.current === "missing") {
      this.previews.forget(id);
      this.onCandidateAbsent(id);
    }
    this.completion++;
    this.notify();
  }
  async resumeReference(): Promise<boolean> {
    const op = this.reference;
    if (!op || op.busy) return false;
    op.busy = true;
    op.failed = false;
    op.missing = false;
    this.notify();
    try {
      if (op.phase === "create") {
        const candidate = await this.host.createVoiceReferenceCandidate(
          op.confirmed,
          op.key,
          op.audio,
          op.name,
          op.description,
          op.transcript,
        );
        op.candidateId = candidate;
        this.previews.register(candidate, op.source);
        op.phase = "read";
      }
      const snapshot = await this.host.voiceStudioSnapshot();
      if (
        !snapshot.candidates.some(
          (candidate) => candidate.id === op.candidateId,
        )
      ) {
        op.missing = true;
        op.failed = true;
        op.recovering = true;
        return false;
      }
      this.latestReferenceId = op.candidateId;
      this.reference = null;
      if (this.stagedReference?.audio === op.audio) {
        this.stagedReference = null;
      }
      this.completion++;
      return true;
    } catch {
      op.failed = true;
      op.recovering = true;
      return false;
    } finally {
      op.busy = false;
      this.notify();
    }
  }
  async abandonReference() {
    const op = this.reference;
    if (!op || op.busy) return;
    op.busy = true;
    op.failed = false;
    this.notify();
    try {
      await this.host.voiceStudioSnapshot();
      this.reference = null;
      this.completion++;
    } catch {
      op.failed = true;
    } finally {
      op.busy = false;
      this.notify();
    }
  }
  async resume(identity: string) {
    const op = this.entries.get(identity);
    if (
      !op ||
      op.busy ||
      op.startError === "retired" ||
      op.startError === "limit"
    )
      return;
    op.busy = true;
    op.failed = false;
    op.startError = null;
    op.abandonFailed = false;
    op.missing = false;
    this.notify();
    try {
      if (op.phase === "start") {
        op.jobId = await this.host.startVoiceJob(op.key, op.request);
        if (op.preview)
          this.previews.accept(
            op.jobId,
            op.request,
            op.preview.options,
            op.preview.time,
            op.preview.epoch,
          );
        if (op.origin) this.jobOrigins.set(op.jobId, op.origin);
        if (op.scope) this.jobScopes.set(op.jobId, op.scope);
        op.phase = "read";
        this.notify();
      }
      const snapshot = await this.host.voiceStudioSnapshot();
      this.rememberJobs(snapshot.jobs);
      if (
        op.jobId !== null &&
        !snapshot.jobs.some((job) => job.id === op.jobId)
      ) {
        op.missing = true;
        op.failed = true;
        op.recovering = true;
        return;
      }
      op.missing = false;
      this.entries.delete(identity);
      this.completion++;
    } catch (cause) {
      op.failed = true;
      op.recovering = true;
      if (op.phase === "start") {
        op.startError =
          cause === "request already dismissed"
            ? "retired"
            : cause ===
                "session task identity limit reached; restart the application"
              ? "limit"
              : "unknown";
      }
    } finally {
      op.busy = false;
      this.notify();
    }
  }
  async abandon(identity: string) {
    const op = this.entries.get(identity);
    if (!op || op.busy) return;
    op.busy = true;
    op.abandonFailed = false;
    this.notify();
    try {
      await this.host.voiceStudioSnapshot();
      this.entries.delete(identity);
      this.completion++;
    } catch {
      op.abandonFailed = true;
    } finally {
      op.busy = false;
      this.notify();
    }
  }
}

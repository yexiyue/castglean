import type { CloneSaveFacts, StudioJob, StudioRequest } from "./bindings";
import {
  type CloneAnalyticsEvents,
  cloneModelCode,
  type PreviewTextKind,
} from "./clone-analytics";
import { currentCloneEpoch, captureAnalyticsEvent as track } from "./telemetry";

type Attempt = {
  candidate: string;
  kind: PreviewTextKind;
  epoch: number | null;
  time: number;
  first: boolean;
  terminal: boolean;
  played: boolean;
};
type Source =
  CloneAnalyticsEvents["voice_clone_source_selected"]["source_kind"];
export type PreviewOptions = { kind: PreviewTextKind; retry?: boolean };

const elapsed = (start: number) =>
  Math.min(3600000, Math.max(0, Math.round(performance.now() - start)));

type Summary = CloneAnalyticsEvents["voice_clone_attempt_ended"];
function increment(count: Summary["retry_bucket"]) {
  return count === "0" ? "1" : count === "1" ? "2" : "3_plus";
}
type Draft = {
  epoch: number | null;
  fields: Summary;
  tries: number;
  firstHeard: boolean;
  quality: CloneSaveFacts["quality"];
  preferred?: ReturnType<typeof cloneModelCode>;
  edits: ClipChanges[];
  earlier: Set<keyof ClipChanges>;
};
export type ClipChanges = {
  trim: boolean;
  dc: boolean;
  normalize: boolean;
  recommended: boolean;
};
function draft(source_kind: Source): Draft {
  return {
    epoch: currentCloneEpoch(),
    tries: 0,
    firstHeard: false,
    quality: "unknown",
    edits: [],
    earlier: new Set(),
    fields: {
      source_kind,
      last_stage: "source",
      outcome: "cancelled",
      processed: false,
      reverted: false,
      preview_played: false,
      asr_edited: false,
      asr_used: false,
      retry_bucket: "0",
      ...(source_kind === "mic" && { rerecord_bucket: "0" as const }),
      feedback_given: false,
      model_changed: false,
      first_attempt_accepted: false,
      applied_operations: { trim: false, dc: false, normalize: false },
      recommended_offered: false,
      recommended_accepted: false,
    },
  };
}
function end(item: Draft | undefined, saved: boolean) {
  if (!item || item.epoch === null || item.epoch !== currentCloneEpoch())
    return;
  track("voice_clone_attempt_ended", {
    ...item.fields,
    outcome: saved ? "success" : "cancelled",
    last_stage: saved ? "saved" : item.fields.last_stage,
    first_attempt_accepted: saved && item.firstHeard && item.tries === 1,
  });
}

// Shared across snapshots, job updates and route changes. Never store text or audio in metrics.
export class ClonePreviews {
  private staged?: Draft;
  private drafts = new Map<string, Draft>();
  replace(source: Source | null) {
    const previous = this.staged;
    const next = source ? draft(source) : undefined;
    // Only retained mic replacements belong to this sequence. Advancing a
    // preview, a discarded capture or replaying a receipt cannot increment it.
    if (
      next?.fields.source_kind === "mic" &&
      next.epoch !== null &&
      previous?.epoch === next.epoch &&
      previous.fields.rerecord_bucket !== undefined
    ) {
      next.fields.rerecord_bucket = increment(previous.fields.rerecord_bucket);
    }
    this.staged = next;
    end(previous, false);
  }
  offered() {
    if (this.staged) this.staged.fields.recommended_offered = true;
  }
  edited(changes: ClipChanges) {
    const item = this.staged;
    if (!item) return;
    const fields = item.fields;
    // Four undo slots plus the current clip. A full restore uses the aggregate below.
    if (item.edits.length === 5) {
      const old = item.edits.shift();
      for (const key of ["trim", "dc", "normalize", "recommended"] as const)
        if (old?.[key]) item.earlier.add(key);
    }
    item.edits.push(changes);
    fields.last_stage = "edited";
    fields.processed = true;
    fields.recommended_accepted ||= changes.recommended;
    for (const key of ["trim", "dc", "normalize"] as const)
      fields.applied_operations[key] ||= changes[key];
  }
  reverted(restore = false) {
    const item = this.staged;
    if (!item) return;
    item.fields.reverted = true;
    const active = (key: "trim" | "dc" | "normalize") =>
      item.earlier.has(key) || item.edits.some((edit) => edit[key]);
    const changes = restore
      ? {
          trim: active("trim"),
          dc: active("dc"),
          normalize: active("normalize"),
        }
      : item.edits.pop();
    if (restore) {
      item.edits = [];
      item.earlier.clear();
    }
    if (!changes || item.epoch === null || item.epoch !== currentCloneEpoch())
      return;
    for (const operation of ["trim", "dc", "normalize"] as const) {
      if (changes[operation])
        track("voice_reference_processing_result", {
          action: "undo",
          operation,
          outcome: "success",
          elapsed_ms: 0,
        });
    }
  }
  ready(
    asrUsed: boolean,
    corrected: boolean,
    quality: CloneSaveFacts["quality"] = "unknown",
  ) {
    const item = this.staged;
    if (!item || item.epoch === null || item.epoch !== currentCloneEpoch())
      return {};
    const fields = item.fields;
    item.quality = quality;
    fields.asr_used = asrUsed;
    fields.asr_edited = corrected;
    return {
      // Ready describes the retained audio. The attempt summary includes undone work.
      processed: item.edits.length > 0 || item.earlier.size > 0,
      recommended_accepted:
        item.earlier.has("recommended") ||
        item.edits.some((edit) => edit.recommended),
      recommended_offered: fields.recommended_offered,
    };
  }
  feedback(id: string, preferred?: ReturnType<typeof cloneModelCode>) {
    const item = this.drafts.get(id);
    if (!item) return;
    item.fields.feedback_given = true;
    if (preferred) item.preferred = preferred;
  }
  saveFacts(id: string): CloneSaveFacts | null {
    const item = this.drafts.get(id);
    if (!item || item.epoch === null || item.epoch !== currentCloneEpoch())
      return null;
    return {
      quality: item.quality,
      retry_bucket: item.fields.retry_bucket,
      rerecord_bucket: item.fields.rerecord_bucket ?? null,
      selected_model: item.preferred ?? null,
      first_attempt_accepted: item.firstHeard && item.tries === 1,
    };
  }
  changed(id: string) {
    const item = this.drafts.get(id);
    if (item) item.fields.model_changed = true;
  }
  complete(id: string, saved: boolean) {
    const item = this.drafts.get(id);
    this.drafts.delete(id);
    end(item, saved);
  }
  private sources = new Map<string, Source>();
  private attempts = new Map<number, Attempt>();
  private starts = new Map<string, { epoch: number | null; time: number }>();
  private last = new Map<string, { epoch: number; job: number | null }>();
  register(candidate: string, source: Source) {
    if (this.sources.has(candidate)) return;
    this.sources.set(candidate, source);
    const item = this.staged ?? draft(source);
    this.staged = undefined;
    item.fields.last_stage = "candidate";
    this.drafts.set(candidate, item);
  }
  forget(candidate: string) {
    this.complete(candidate, false);
    this.sources.delete(candidate);
    this.starts.delete(candidate);
    this.last.delete(candidate);
    for (const [id, attempt] of this.attempts)
      if (attempt.candidate === candidate) this.attempts.delete(id);
  }
  accept(
    id: number,
    request: StudioRequest,
    options: PreviewOptions,
    time: number,
    epoch: number | null,
  ) {
    if (
      this.attempts.has(id) ||
      request.kind !== "audition" ||
      request.voice.kind !== "candidate"
    )
      return;
    const candidate = request.voice.id;
    const source = this.sources.get(candidate);
    if (!source) return;
    const summary = this.drafts.get(candidate);
    if (summary) {
      summary.tries++;
      summary.fields.last_stage = "requested";
      if (options.retry) {
        summary.fields.retry_bucket = increment(summary.fields.retry_bucket);
      }
    }
    const first = this.starts.get(candidate)?.epoch !== epoch;
    if (first) this.starts.set(candidate, { epoch, time });
    this.attempts.set(id, {
      candidate,
      kind: options.kind,
      time,
      epoch,
      first,
      terminal: false,
      played: false,
    });
    if (epoch !== null && epoch === currentCloneEpoch())
      track("voice_clone_preview_requested", {
        model: cloneModelCode(request),
        device: request.device,
        source_kind: source,
        text_kind: options.kind,
        retry: !!options.retry,
      });
  }
  retry(id: number): PreviewOptions | undefined {
    const attempt = this.attempts.get(id);
    return attempt ? { kind: attempt.kind, retry: true } : undefined;
  }
  observe(job: StudioJob) {
    const a = this.attempts.get(job.id);
    if (
      !a ||
      a.terminal ||
      job.request.kind !== "audition" ||
      job.request.voice.kind !== "candidate" ||
      job.request.voice.id !== a.candidate ||
      !["Succeeded", "Failed", "Cancelled"].includes(job.state)
    )
      return;
    a.terminal = true;
    if (a.epoch === null || a.epoch !== currentCloneEpoch()) return;
    const props = {
      model: cloneModelCode(job.request),
      device: job.request.device,
      elapsed_ms: elapsed(a.time),
    };
    if (job.state === "Succeeded" && job.audio)
      track("voice_clone_preview_completed", { ...props, outcome: "success" });
    else
      track("voice_clone_preview_failed", {
        ...props,
        outcome: job.state === "Cancelled" ? "cancelled" : "failed",
        reason: job.state === "Cancelled" ? "interrupted" : "other",
      });
  }
  original(candidate: string) {
    const epoch = currentCloneEpoch();
    if (epoch === null || !this.sources.has(candidate)) return;
    const previous = this.last.get(candidate);
    if (previous?.epoch === epoch && previous.job !== null)
      track("voice_clone_comparison_used", { comparison: "original" });
    this.last.set(candidate, { epoch, job: null });
  }
  played(job: StudioJob, jobs: StudioJob[]) {
    const a = this.attempts.get(job.id);
    if (
      !a ||
      job.request.kind !== "audition" ||
      job.request.voice.kind !== "candidate" ||
      job.request.voice.id !== a.candidate ||
      job.state !== "Succeeded" ||
      !job.audio
    )
      return;
    this.observe(job);
    const source = this.sources.get(a.candidate);
    if (!source || a.epoch === null || a.epoch !== currentCloneEpoch()) return;
    const previous = this.last.get(a.candidate);
    this.last.set(a.candidate, { epoch: a.epoch, job: job.id });
    if (previous?.epoch === a.epoch && previous.job !== job.id) {
      const prior = jobs.find((row) => row.id === previous.job)?.request;
      if (previous.job === null)
        track("voice_clone_comparison_used", { comparison: "original" });
      else if (
        prior?.kind === "audition" &&
        prior.text === job.request.text &&
        (prior.model !== job.request.model ||
          prior.backend !== job.request.backend)
      )
        track("voice_clone_comparison_used", { comparison: "models" });
    }
    if (a.played) return;
    a.played = true;
    const item = this.drafts.get(a.candidate);
    if (item) {
      item.fields.preview_played = true;
      item.fields.last_stage = "played";
      item.firstHeard ||= a.first;
    }
    track("voice_clone_preview_played", {
      model: cloneModelCode(job.request),
      device: job.request.device,
      elapsed_ms: elapsed(this.starts.get(a.candidate)?.time ?? a.time),
      source_kind: source,
      first_attempt: a.first,
    });
  }
}

import type {
  InferenceDevice,
  ModelEntry,
  StudioJob_Serialize,
} from "@/lib/bindings";
import { cloneModelCode, type PreviewTextKind } from "@/lib/clone-analytics";
import { modelId } from "@/lib/models";
import {
  captureAnalyticsEvent,
  currentCloneEpoch,
  type FrontendAnalyticsEvents,
} from "@/lib/telemetry";
import type { ListenBatch, ListenRow } from "./listen-batch";

export type AuditionSession = { batch: ListenBatch | null } | null;

function track<K extends keyof FrontendAnalyticsEvents>(
  event: K,
  fields: FrontendAnalyticsEvents[K],
) {
  try {
    captureAnalyticsEvent(event, fields);
  } catch {
    // A transport error must not turn a successful job or receipt into a failure.
  }
}

function activeEpoch(session: AuditionSession, row: ListenRow) {
  const batch = session?.batch;
  return batch &&
    batch.active === row.clip.id &&
    batch.rows.includes(row) &&
    batch.epoch !== null &&
    batch.epoch === currentCloneEpoch()
    ? batch.epoch
    : null;
}

export function changedAuditionModel(
  session: AuditionSession,
  row: ListenRow,
  from?: ModelEntry,
  to?: ModelEntry,
) {
  if (
    !from ||
    !to ||
    modelId(from) === modelId(to) ||
    activeEpoch(session, row) === null
  )
    return;
  track("voice_clone_model_changed", {
    from_model: cloneModelCode(from),
    to_model: cloneModelCode(to),
  });
}

const elapsed = (start: number) =>
  Math.min(3600000, Math.max(0, Math.round(performance.now() - start)));

// The original take survives editor revisions. A failed replacement may leave
// an older result playable, so keep its own attempt facts until first playback.
const starts = new WeakMap<ListenRow["clip"]["original"], number>();
const results = new WeakMap<
  StudioJob_Serialize,
  {
    epoch: number;
    start: number;
    first: boolean;
  }
>();

export function beginAudition(
  session: AuditionSession,
  row: ListenRow,
  input: { backend: string; model: string; device: InferenceDevice },
  text_kind: PreviewTextKind,
) {
  const epoch = activeEpoch(session, row);
  if (epoch === null) return;
  const { original, source_kind } = row.clip;
  const time = performance.now();
  const start = starts.get(original) ?? time;
  starts.set(original, start);
  const first = row.attempts === 1;
  const props = { model: cloneModelCode(input), device: input.device };
  track("voice_clone_preview_requested", {
    ...props,
    source_kind,
    text_kind,
    retry: !first,
  });
  return (job: StudioJob_Serialize | null, cancelled: boolean) => {
    if (activeEpoch(session, row) !== epoch) return;
    const elapsed_ms = elapsed(time);
    if (job && !cancelled) {
      results.set(job, { epoch, start, first });
      track("voice_clone_preview_completed", {
        ...props,
        elapsed_ms,
        outcome: "success",
      });
    } else {
      track("voice_clone_preview_failed", {
        ...props,
        elapsed_ms,
        outcome: cancelled ? "cancelled" : "failed",
        reason: cancelled ? "interrupted" : "other",
      });
    }
  };
}

export function auditionPlaying(
  session: AuditionSession,
  row: ListenRow,
  job: StudioJob_Serialize,
) {
  const facts = results.get(job);
  const { request } = job;
  if (
    !facts ||
    request.kind !== "audition" ||
    activeEpoch(session, row) !== facts.epoch
  )
    return;
  const elapsed_ms = elapsed(facts.start);
  return () => {
    if (!results.delete(job) || activeEpoch(session, row) !== facts.epoch)
      return;
    track("voice_clone_preview_played", {
      model: cloneModelCode(request),
      device: request.device,
      source_kind: row.clip.source_kind,
      elapsed_ms,
      first_attempt: facts.first,
    });
  };
}

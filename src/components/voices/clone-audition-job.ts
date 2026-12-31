import type { commands, ModelEntry, StudioJob_Serialize } from "@/lib/bindings";
import type { PreviewTextKind } from "@/lib/clone-analytics";
import { supportsReference } from "@/lib/reference-duration";
import { auditionDevice } from "@/lib/voice-assignment";
import {
  type AuditionSession,
  auditionPlaying,
  beginAudition,
} from "./clone-audition-analytics";
import { type ListenRow, reviewed } from "./listen-batch";

type Host = Pick<
  typeof commands,
  | "previewVoiceReference"
  | "startVoiceJob"
  | "voiceStudioSnapshot"
  | "cancelVoiceJob"
  | "dismissVoiceJob"
  | "discardVoiceCandidate"
>;

export function auditionInput(row: ListenRow, model: ModelEntry, text: string) {
  const { clip } = row;
  const { duration } = clip.selected;
  const device = auditionDevice(model);
  if (
    !reviewed(clip) ||
    !clip.selected.audio ||
    !model.capabilities.reference_cloning ||
    model.resource !== "Ready" ||
    !device ||
    duration == null ||
    !supportsReference(model, duration) ||
    !text.trim() ||
    text.includes("\0") ||
    [...text].length > 500
  )
    return null;
  return {
    backend: model.backend,
    model: model.model,
    device,
    text: text.trim(),
  };
}

const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 300));

// A lost response must not strand a job or force the user to reopen the draft.
async function release(action: () => Promise<unknown>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await action();
      return;
    } catch (error) {
      if (error === "unknown job" || error === "unknown candidate") return;
      // After a snapshot outage dismiss is itself a terminal-state check.
      if (attempt >= 2 && error !== "job is still active") throw error;
      await wait();
    }
  }
}

async function watchJob(
  host: Host,
  id: number,
  cancelled: () => boolean,
  progress: (
    state: StudioJob_Serialize["state"],
    job?: StudioJob_Serialize,
  ) => void,
) {
  let cancelling = false;
  let failures = 0;
  for (;;) {
    if (cancelled() && !cancelling) {
      // A cancelled worker may still hold the candidate until it exits.
      cancelling = await host.cancelVoiceJob(id).then(
        () => true,
        () => false,
      );
    }
    const snapshot = await host.voiceStudioSnapshot().catch(() => null);
    if (snapshot) {
      failures = 0;
      const job = snapshot.jobs.find((item) => item.id === id);
      if (!job) throw new Error("missing audition");
      if (
        job.state === "Succeeded" ||
        job.state === "Failed" ||
        job.state === "Cancelled"
      )
        return job;
      if (!cancelled()) progress(job.state, job);
    } else if (++failures >= 3) {
      await host.cancelVoiceJob(id).catch(() => {});
      throw new Error("unavailable");
    }
    await wait();
  }
}

// Only the completed result belongs to the draft. A failed replacement leaves
// its previous playable result intact. A changed reference may never reuse it.
export async function runCloneAudition(
  host: Host,
  row: ListenRow,
  model: ModelEntry,
  text: string,
  signal: AbortSignal,
  progress: (
    state: StudioJob_Serialize["state"],
    job?: StudioJob_Serialize,
  ) => void,
  session: AuditionSession,
  textKind: PreviewTextKind,
) {
  const input = auditionInput(row, model, text);
  if (!input) throw new Error("invalid audition");
  if (signal.aborted) return null;
  row.attempts = (row.attempts ?? 0) + 1;
  const finish = beginAudition(session, row, input, textKind);
  try {
    const job = await submitAudition(host, row, input, signal, progress);
    finish?.(job, signal.aborted || !job);
    return job;
  } catch (error) {
    finish?.(null, signal.aborted);
    throw error;
  }
}

async function submitAudition(
  host: Host,
  row: ListenRow,
  input: NonNullable<ReturnType<typeof auditionInput>>,
  signal: AbortSignal,
  progress: (
    state: StudioJob_Serialize["state"],
    job?: StudioJob_Serialize,
  ) => void,
) {
  const { clip, previewStale } = row;
  const {
    revision,
    transcript,
    selected: { audio },
  } = clip;
  const cancelled = () =>
    signal.aborted ||
    row.clip !== clip ||
    row.previewStale !== previewStale ||
    clip.revision !== revision ||
    clip.selected.audio !== audio ||
    clip.transcript !== transcript ||
    !reviewed(clip);

  if (cancelled()) return null;
  if (previewStale) {
    const { preview, candidate } = clip;
    if (preview) await release(() => host.dismissVoiceJob(preview.id));
    if (candidate) await release(() => host.discardVoiceCandidate(candidate));
    clip.preview = null;
    clip.candidate = null;
    clip.played = false;
    row.approve = false;
    if (cancelled()) return null;
  }
  const previous = clip.preview;
  const existing = clip.candidate;
  const candidate =
    existing ??
    (await host.previewVoiceReference(audio, transcript.trim(), true));
  let id: number | undefined;
  let accepted = false;
  try {
    if (cancelled()) return null;
    const request = {
      kind: "audition" as const,
      ...input,
      voice: { kind: "candidate" as const, id: candidate },
      style: null,
    };
    const matches = (job: StudioJob_Serialize) => {
      const actual = job.request;
      return (
        job.id !== previous?.id &&
        actual.kind === "audition" &&
        actual.voice.kind === "candidate" &&
        actual.voice.id === candidate &&
        actual.text === input.text &&
        actual.backend === input.backend &&
        actual.model === input.model &&
        actual.device === input.device &&
        actual.style == null
      );
    };
    try {
      id = await host.startVoiceJob(crypto.randomUUID(), request);
    } catch (error) {
      // The engine can reject after allocating a public job. This candidate
      // is private to this row and only one replacement can be in flight.
      const snapshot = await host.voiceStudioSnapshot();
      const matching = snapshot.jobs.filter(matches);
      if (matching.length === 1) id = matching[0].id;
      if (id == null) throw error;
    }
    const job = await watchJob(host, id, cancelled, progress);
    if (cancelled() || job.state === "Cancelled") return null;
    if (job.state !== "Succeeded" || !job.audio || !matches(job))
      throw new Error("failed audition");
    if (previous) {
      await release(() => host.dismissVoiceJob(previous.id));
      clip.preview = null;
      clip.played = false;
      row.approve = false;
      if (cancelled()) return null;
    }
    clip.candidate = candidate;
    clip.preview = job;
    clip.played = false;
    row.approve = false;
    row.previewStale = false;
    accepted = true;
    return job;
  } finally {
    if (!accepted) {
      const jobId = id;
      try {
        if (jobId != null) await release(() => host.dismissVoiceJob(jobId));
      } finally {
        if (!existing)
          await release(() => host.discardVoiceCandidate(candidate));
      }
    }
  }
}

// Called only from VoicePlayback's media "playing" callback, while it holds
// the lease. A successful IPC reply may arrive after an edit or a row switch.
export async function recordClonePlayback(
  host: Pick<typeof commands, "markClonePreviewPlayed">,
  row: ListenRow,
  job: StudioJob_Serialize,
  active: () => boolean,
  session: AuditionSession,
) {
  const { clip } = row;
  const {
    revision,
    transcript,
    selected: { audio },
  } = clip;
  const current = () =>
    active() &&
    row.clip === clip &&
    !row.previewStale &&
    !clip.played &&
    clip.preview?.id === job.id &&
    clip.preview.audio === job.audio &&
    job.request.kind === "audition" &&
    job.request.voice.kind === "candidate" &&
    job.request.voice.id === clip.candidate &&
    clip.revision === revision &&
    clip.selected.audio === audio &&
    clip.transcript === transcript &&
    reviewed(clip);
  if (!current() || job.state !== "Succeeded" || !job.audio) return false;
  const report = auditionPlaying(session, row, job);
  await host.markClonePreviewPlayed(job.id);
  if (!current()) return false;
  clip.played = true;
  report?.();
  return true;
}

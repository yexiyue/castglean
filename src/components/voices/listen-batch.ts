import type {
  CloneEntry,
  CloneSaveFacts,
  commands,
  ReferenceSet,
  StagedReferenceAudio,
  StudioJob_Serialize,
} from "@/lib/bindings";
import type { CloneOrigin } from "@/lib/clone-application";

export type ListenSnapshot = NonNullable<
  Awaited<ReturnType<typeof commands.listenSnapshot>>
>;
export const MAX_TAKES = 8;
export type CapturedClip = ListenSnapshot["clips"][number];
export type ListenClip = Omit<CapturedClip, "source_kind"> & {
  source_kind: "file" | "system" | "mic";
  previous_text: string | null;
  confirmed: boolean;
  rights: boolean;
  candidate: string | null;
  preview: StudioJob_Serialize | null;
  played: boolean;
};
export type DraftDefaults = Pick<
  ListenBatch,
  "name" | "description" | "entry" | "origin" | "epoch"
>;

export type ListenRow = {
  clip: ListenClip;
  include: boolean;
  label: string;
  history: StagedReferenceAudio[];
  auditionText?: string;
  auditionModel?: string;
  attempts?: number;
  quality?: CloneSaveFacts["quality"];
  offered?: boolean;
  recommendedAudio?: string;
  fromAsr?: boolean;
  cleared?: boolean;
  previewStale?: boolean;
  approve?: boolean;
};
export type ListenBatch = {
  lastTicket?: string;
  rows: ListenRow[];
  active: string;
  primary: string;
  name: string;
  description: string;
  entry: CloneEntry;
  origin: CloneOrigin | null;
  epoch: number | null;
  plan?: SavePlan;
};
type SaveItem = {
  id: string;
  audio: string;
  transcript: string;
  label: string;
  createKey: string;
  candidate?: string;
  edit?: { key: string; revision: number };
  saved?: boolean;
  approve?: boolean;
  approval?: { key: string; revision: number; version: string };
  skipped?: boolean;
};
type SavePlan = {
  items: SaveItem[];
  voice?: string;
  set?: ReferenceSet;
  busy: boolean;
  conflictSet?: ReferenceSet;
  unheard?: boolean;
  failed?: "conflict" | "duplicate" | "capacity" | "retry";
};
type Host = Pick<
  typeof commands,
  | "createVoiceReferenceCandidate"
  | "saveVoiceCandidate"
  | "referenceSet"
  | "editReferenceSet"
  | "discardVoiceCandidate"
  | "dismissVoiceJob"
  | "discardVoiceReferenceAudio"
>;

const encoder = new TextEncoder();

export function validText(value: string, limit = 16384) {
  const text = value.trim();
  return !!text && encoder.encode(text).length <= limit;
}

export function validLabel(value: string) {
  const label = value.trim();
  return !!label && [...label].length <= 60 && !/\p{Cc}/u.test(label);
}

export function reviewed(clip: ListenClip) {
  return clip.confirmed && clip.rights && validText(clip.transcript);
}

// Switching the editor never opts a take in. Only a sole selection has
// an unambiguous default when the previous default is removed.
export function setIncluded(
  batch: ListenBatch,
  row: ListenRow,
  include: boolean,
) {
  if (batch.plan) return;
  row.include = include && reviewed(row.clip);
  if (!row.include) row.approve = false;
  const selected = batch.rows.filter((r) => r.include);
  if (!selected.some((r) => r.clip.id === batch.primary))
    batch.primary = selected.length === 1 ? selected[0].clip.id : "";
}

export function appendTakes(
  current: ListenBatch | null,
  inputs: (CapturedClip | StagedReferenceAudio)[],
  defaults: DraftDefaults,
  label: (index: number) => string,
): ListenBatch | null {
  if (!inputs.length) return current;
  const count = current?.rows.length ?? 0;
  if (current?.plan || count + inputs.length > MAX_TAKES)
    throw new Error("capacity");
  const added: ListenRow[] = inputs.map((input, i) => {
    const data =
      "selected" in input
        ? input
        : {
            id: input.audio,
            revision: 1,
            original: input,
            selected: input,
            isolated: null,
            interrupted: false,
            limited: false,
            selected_isolated: false,
            error: null,
            stage: "ready" as const,
            transcript: "",
            source_kind: "file",
          };
    const source = data.source_kind;
    return {
      clip: {
        ...data,
        source_kind: source === "file" || source === "mic" ? source : "system",
        confirmed: false,
        rights: false,
        previous_text: null,
        candidate: null,
        preview: null,
        played: false,
      },
      include: false,
      label: label(count + i + 1),
      fromAsr: !!data.transcript,
      history: [],
    };
  });
  const batch: ListenBatch = current ?? {
    ...defaults,
    rows: [],
    primary: "",
    active: "",
  };
  batch.rows.push(...added);
  batch.active = added[0].clip.id;
  return batch;
}

// A release reply can be lost after a successful handoff. Replaying that ticket
// must preserve both earlier imports and changes made in the main window.
export function receiveBatch(
  current: ListenBatch | null,
  snapshot: ListenSnapshot,
  defaults: DraftDefaults,
  label: (index: number) => string,
) {
  if (snapshot.owner !== "main" || !snapshot.ticket)
    throw new Error("ownership");
  if (current?.lastTicket === snapshot.ticket) return current;
  const batch = appendTakes(current, snapshot.clips, defaults, label);
  if (batch) batch.lastTicket = snapshot.ticket;
  return batch;
}

export function removeTake(batch: ListenBatch, row: ListenRow) {
  const index = batch.rows.indexOf(row);
  if (batch.plan || index === -1) return;
  batch.rows.splice(index, 1);
  if (batch.active === row.clip.id)
    batch.active = (batch.rows[index] ?? batch.rows.at(-1))?.clip.id ?? "";
  if (batch.rows.length === 1) setIncluded(batch, batch.rows[0], true);
  else setIncluded(batch, row, false);
}

// A late result may refer to the same take ID but an older edit.
export function replaceActiveRow(
  batch: ListenBatch,
  row: ListenRow,
  next: ListenRow,
) {
  const index = batch.rows.indexOf(row);
  if (batch.plan || batch.active !== row.clip.id || index < 0) return false;
  batch.rows[index] = next;
  setIncluded(batch, next, batch.rows.length === 1 || next.include);
  return true;
}

export function changeAudio(
  row: ListenRow,
  selected: StagedReferenceAudio,
  undo = false,
): ListenRow {
  const { clip, history } = row;
  return {
    ...row,
    include: false,
    previewStale: true,
    approve: false,
    fromAsr: false,
    cleared: false,
    quality: undefined,
    history: undo ? history.slice(0, -1) : [...history, clip.selected],
    clip: {
      ...clip,
      selected,
      revision: clip.revision + 1,
      previous_text: clip.previous_text || clip.transcript || null,
      transcript: "",
      confirmed: false,
      rights: false,
      played: false,
      selected_isolated: selected.audio === clip.isolated?.audio,
    },
  };
}

export function savedVoiceId({ plan }: ListenBatch) {
  return plan &&
    !plan.busy &&
    !plan.failed &&
    plan.items.every((item) => (item.saved && !item.approve) || item.skipped)
    ? plan.voice
    : undefined;
}

export function canSave(batch: ListenBatch) {
  return (
    validText(batch.name, 256) &&
    validText(batch.description) &&
    batch.rows.some(
      ({ include, clip }) => include && clip.id === batch.primary,
    ) &&
    batch.rows.every(
      ({ clip, label, include }) =>
        !include ||
        (reviewed(clip) && (clip.id === batch.primary || validLabel(label))),
    )
  );
}

function freeze(batch: ListenBatch): SavePlan {
  const chosen = batch.rows.filter((row) => row.include);
  // Keep capture order after the default, which creates the voice.
  const index = chosen.findIndex(({ clip }) => clip.id === batch.primary);
  chosen.unshift(...chosen.splice(index, 1));
  const items = chosen.map(({ clip, label, approve, previewStale }) => ({
    approve: !!approve && clip.played && !previewStale,
    id: clip.id,
    audio: clip.selected.audio,
    transcript: clip.transcript.trim(),
    label: label.trim(),
    createKey: crypto.randomUUID(),
  }));
  return { items, busy: false };
}

async function clearPreviews(host: Host, rows: ListenRow[]) {
  // Jobs hold references to candidates. Free these first, even for an eight-take batch.
  for (const { clip } of rows) {
    if (clip.preview)
      await host
        .dismissVoiceJob(clip.preview.id)
        .then(() => {
          clip.preview = null;
        })
        .catch(() => {});
    if (clip.candidate)
      await host
        .discardVoiceCandidate(clip.candidate)
        .then(() => {
          clip.candidate = null;
        })
        .catch(() => {});
  }
}

export async function releaseBatch(host: Host, batch: ListenBatch) {
  await releaseRows(host, batch.rows);
  for (const item of batch.plan?.items ?? []) {
    if (
      item.candidate &&
      (item.id === batch.primary || !item.saved || item.approve)
    )
      await host.discardVoiceCandidate(item.candidate).catch(() => {});
  }
}

export async function releaseRows(host: Host, rows: ListenRow[]) {
  await clearPreviews(host, rows);
  const ids = new Set<string>();
  for (const { clip, history } of rows) {
    for (const audio of [
      clip.original,
      clip.isolated,
      clip.selected,
      ...history,
    ])
      if (audio) ids.add(audio.audio);
  }
  for (const id of ids)
    await host.discardVoiceReferenceAudio(id).catch(() => {});
}

const capacityError = "candidate budget exceeded; discard a candidate first";

function pendingItem(plan: SavePlan) {
  return plan.items.find((item) => !item.saved && !item.skipped);
}

export function skipDuplicate(batch: ListenBatch) {
  const plan = batch.plan;
  if (!plan || plan.busy || plan.failed !== "duplicate") return;
  const item = pendingItem(plan);
  if (item?.edit) item.skipped = true;
}

// A failed confirmation can be retried without saving the recording twice.
async function confirmPlayback(
  host: Host,
  plan: SavePlan,
  item: SaveItem,
  candidate: string,
) {
  if (!plan.voice) throw new Error("missing default");
  plan.set ??= await host.referenceSet(plan.voice);
  const version =
    item === plan.items[0] ? plan.set.anchor : plan.set.versions.at(-1)?.id;
  if (!version) throw new Error("missing version");
  item.approval ??= {
    key: crypto.randomUUID(),
    revision: plan.set.revision,
    version,
  };
  const approval = item.approval;
  try {
    // Approval is a separate explicit decision. The host verifies the
    // candidate fingerprint and actual playback before changing the set.
    plan.set = await host.editReferenceSet(
      plan.voice,
      approval.revision,
      approval.key,
      {
        type: "confirm",
        candidate,
        version: approval.version,
      },
    );
  } catch (error) {
    if (error !== "unheard" && error !== "unavailable" && error !== "conflict")
      throw error;
    plan.unheard = true;
  }
  item.approve = false;
}

// This journal lives with the in-memory studio draft, including while its page
// is unmounted. Creating a candidate consumes its input handle. Replay exactly
// the same UUID after a lost reply, and never recreate a receipted candidate.
export async function saveBatch(
  host: Host,
  batch: ListenBatch,
  changed: () => void,
  facts: () => CloneSaveFacts | null,
  stopPlayback?: () => Promise<void>,
) {
  if (batch.plan?.busy || !canSave(batch)) return;
  batch.plan ??= freeze(batch);
  const plan = batch.plan;
  if (plan.failed === "conflict" && plan.conflictSet) {
    const item = pendingItem(plan);
    if (item) {
      item.edit = undefined;
      item.approval = undefined;
    }
    plan.set = plan.conflictSet;
    plan.conflictSet = undefined;
  }
  plan.busy = true;
  plan.failed = undefined;
  changed();
  try {
    await stopPlayback?.();
    if (!plan.items[0].candidate) await clearPreviews(host, batch.rows);
    for (const item of plan.items) {
      if (item.skipped) {
        if (item.candidate) {
          await host.discardVoiceCandidate(item.candidate).catch(() => {});
          item.candidate = undefined;
        }
        continue;
      }
      if (item.saved && !item.approve) continue;
      if (!item.candidate) {
        item.candidate = await host.createVoiceReferenceCandidate(
          true,
          item.createKey,
          item.audio,
          batch.name.trim(),
          batch.description.trim(),
          item.transcript,
        );
        changed();
      }
      if (!item.saved && item.id === batch.primary) {
        const voice = await host.saveVoiceCandidate(
          item.candidate,
          batch.entry,
          facts(),
        );
        plan.voice = voice.id;
        item.saved = true;
      } else if (!item.saved) {
        if (!plan.voice) throw new Error("missing default");
        plan.set ??= await host.referenceSet(plan.voice);
        item.edit ??= { key: crypto.randomUUID(), revision: plan.set.revision };
        plan.set = await host.editReferenceSet(
          plan.voice,
          item.edit.revision,
          item.edit.key,
          {
            type: "add",
            candidate: item.candidate,
            label: item.label,
            parent: null,
          },
        );
        item.saved = true;
      }
      if (item.approve) await confirmPlayback(host, plan, item, item.candidate);
      if (item.id !== batch.primary)
        await host.discardVoiceCandidate(item.candidate).catch(() => {});
      changed();
    }
  } catch (error) {
    const unsaved = pendingItem(plan);
    if (error === capacityError && unsaved && !unsaved.candidate) {
      // The host caches definite rejections. Transport failures keep the key.
      unsaved.createKey = crypto.randomUUID();
      plan.failed = "capacity";
    } else if (error === "conflict" && plan.voice && unsaved?.edit) {
      plan.conflictSet = await host
        .referenceSet(plan.voice)
        .catch(() => undefined);
      plan.failed = "conflict";
    } else {
      plan.failed =
        error === "duplicate" && unsaved?.edit ? "duplicate" : "retry";
    }
  } finally {
    plan.busy = false;
    changed();
  }
}

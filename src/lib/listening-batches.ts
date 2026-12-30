import {
  commands,
  events,
  type ListeningBatch_Serialize as Batch,
  type ListeningBatchRequested as Identity,
} from "./bindings";
import { chapterPlaybackIntent } from "./chapter-playback";

type Snapshot = {
  batch: Batch | null;
  failed: boolean;
  prepared: string | null;
};
const empty: Snapshot = { batch: null, failed: false, prepared: null };

// Entering the audio queue commits the cast. Unit and end-of-run updates leave this key stable.
function preparationKey(batch: Batch | null) {
  if (batch?.mode !== "multi_role") return null;
  for (let index = batch.chapters.length - 1; index >= 0; index--) {
    const item = batch.chapters[index];
    if (
      ["waiting_for_audio", "generating", "completed", "failed"].includes(
        item.stage,
      )
    )
      return JSON.stringify([batch.projectId, batch.id, item.chapterId]);
  }
  return null;
}
type Listener = () => void;
type Play = (request: Identity) => void;
const queries = new Map<string, Query>();
const players = new Set<Play>();
// A number captures the user's playback choice at submission. Null means already handled.
const requests = new Map<string, number | null>();
const keyFor = (project: string, id: string | null) =>
  JSON.stringify([project, id]);

function remember(key: string, intent: number | null) {
  requests.set(key, intent);
  if (requests.size > 64)
    requests.delete(requests.keys().next().value as string);
}

export function reserveListeningRequest(
  projectId: string,
  batchId: string,
  resume = false,
) {
  const key = keyFor(projectId, batchId);
  if (resume || requests.get(key) !== null)
    remember(key, chapterPlaybackIntent());
}

/** A command reply and its event may race. Neither checkpoints nor reads request playback. */
export function acceptListeningRequest(request: Identity) {
  const key = keyFor(request.projectId, request.batchId);
  const intent = requests.get(key);
  if (intent === null) return;
  remember(key, null);
  invalidate(request);
  if (intent !== undefined && intent !== chapterPlaybackIntent()) return;
  for (const play of players) play(request);
}

function invalidate({ projectId, batchId }: Identity) {
  void queries.get(keyFor(projectId, null))?.refresh();
  void queries.get(keyFor(projectId, batchId))?.refresh();
}

let disconnect: (() => void) | undefined;
function connect() {
  if (disconnect) return;
  let live = true;
  const subscriptions = [
    events.listeningBatchRequested.listen(({ payload }) => {
      if (live) acceptListeningRequest(payload);
    }),
    events.listeningBatchChanged.listen(({ payload }) => {
      if (live) invalidate(payload);
    }),
  ];
  // Re-read after subscription to close the initial read/subscribe gap.
  void Promise.allSettled(subscriptions).then(() => {
    if (live) for (const query of queries.values()) void query.refresh();
  });
  disconnect = () => {
    live = false;
    for (const sub of subscriptions)
      void sub.then(
        (stop) => stop(),
        () => {},
      );
  };
}

function release() {
  if (queries.size || players.size) return;
  disconnect?.();
  disconnect = undefined;
}

export function onListeningRequest(play: Play) {
  players.add(play);
  connect();
  return () => {
    players.delete(play);
    release();
  };
}

/** Latest-in-book and pinned reads have distinct identities. A late read can never retarget a player. */
class Query {
  snapshot = empty;
  listeners = new Set<Listener>();
  private sequence = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private fingerprint?: string;

  constructor(
    private projectId: string,
    private batchId: string | null,
  ) {}

  dispose() {
    this.sequence++;
    clearTimeout(this.timer);
  }

  async refresh() {
    const serial = ++this.sequence;
    clearTimeout(this.timer);
    try {
      const batch = await commands.listeningBatchStatus(
        this.projectId,
        this.batchId,
      );
      if (serial !== this.sequence) return;
      if (
        batch &&
        (batch.projectId !== this.projectId ||
          (this.batchId !== null && batch.id !== this.batchId))
      )
        throw new Error("Invalid listening scope");
      const fingerprint = JSON.stringify(batch);
      if (this.snapshot.failed || fingerprint !== this.fingerprint) {
        this.fingerprint = fingerprint;
        this.snapshot = {
          batch,
          prepared: preparationKey(batch),
          failed: false,
        };
        for (const listener of this.listeners) listener();
      }
    } catch {
      if (serial !== this.sequence) return;
      if (!this.snapshot.failed) {
        this.snapshot = { ...this.snapshot, failed: true };
        for (const listener of this.listeners) listener();
      }
    }
    const { batch, failed } = this.snapshot;
    if (
      serial !== this.sequence ||
      (!failed &&
        this.batchId &&
        batch?.status === "finished" &&
        batch.ready === batch.total)
    )
      return;
    const delay = failed || batch?.status === "running" ? 1000 : 5000;
    this.timer = setTimeout(() => void this.refresh(), delay);
  }
}

export function listeningBatchSource(
  projectId: string | undefined,
  batchId: string | null,
) {
  const key = keyFor(projectId ?? "", batchId);
  return {
    snapshot: () => queries.get(key)?.snapshot ?? empty,
    refresh: async () => queries.get(key)?.refresh(),
    subscribe(listener: Listener) {
      if (!projectId) return () => {};
      let query = queries.get(key);
      if (!query) {
        query = new Query(projectId, batchId);
        queries.set(key, query);
        connect();
        void query.refresh();
      }
      query.listeners.add(listener);
      return () => {
        query.listeners.delete(listener);
        if (!query.listeners.size) {
          query.dispose();
          queries.delete(key);
          release();
        }
      };
    },
  };
}

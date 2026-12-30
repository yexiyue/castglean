import { useLingui } from "@lingui/react/macro";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import { useVoiceLibrary } from "@/hooks/use-voice-library";
import {
  type CloneEntry,
  commands,
  type StagedReferenceAudio,
} from "@/lib/bindings";
import { audioFormat, durationBucket } from "@/lib/clone-analytics";
import type { CloneOrigin, SavedClone } from "@/lib/clone-application";
import { useDesktopSession, useWorkspaceState } from "@/lib/desktop-session";
import { listen } from "@/lib/ipc";
import { setListenPlaybackBlocked } from "@/lib/listen-playback";
import { captureAnalyticsEvent, currentCloneEpoch } from "@/lib/telemetry";
import {
  appendTakes,
  canSave,
  type DraftDefaults as Defaults,
  type ListenBatch,
  type ListenRow,
  type ListenSnapshot,
  MAX_TAKES,
  receiveBatch,
  releaseBatch,
  releaseRows,
  removeTake,
  saveBatch,
  savedVoiceId,
} from "./listen-batch";
import { useVoicePlayer } from "./voice-player";

type Action = "read" | "open" | "finish";
// Keep receipt and ownership changes synchronous across route changes. A second
// mounted page subscribes to the same transaction instead of starting another.
class Handoff {
  batch: ListenBatch | null = null;
  remote: ListenSnapshot | null = null;
  defaults?: Defaults;
  picker?: string;
  importError = "";
  failed: string[] = [];
  action?: Action;
  queued?: Action;
  error = false;
  get opening() {
    return this.action === "open";
  }
  get occupied() {
    return !!this.remote || !!this.batch || this.opening || !!this.picker;
  }
  closing = false;
  source: "checking" | "unsupported" | "permission" | "unavailable" | "ready" =
    "checking";
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.version;
  changed = () => {
    this.version++;
    for (const listener of this.listeners) listener();
  };
  async checkSources() {
    this.source = "checking";
    this.changed();
    try {
      this.source = (await commands.listenSources(null))?.length
        ? "ready"
        : "unavailable";
    } catch (error) {
      this.source =
        error === "capture_unsupported"
          ? "unsupported"
          : error === "capture_permission"
            ? "permission"
            : "unavailable";
    }
    this.changed();
  }
}

export function useListenHandoff(
  entry: CloneEntry,
  origin: CloneOrigin | null,
) {
  const { t } = useLingui();
  const operations = useStudioOperations();
  const navigate = useNavigate();
  const router = useRouter();
  const { workspace } = useDesktopSession();
  const { stop } = useVoicePlayer();
  const [session, setSession] = useWorkspaceState(
    "voice-studio",
    "listen-handoff",
    new Handoff(),
  );
  useSyncExternalStore(session.subscribe, session.snapshot);
  const { batch } = session;
  const library = useVoiceLibrary("");
  function publish() {
    operations.setDraftDirty("studio:listen", session.occupied);
    session.changed();
  }
  function defaults(): Defaults {
    const names = new Set(library.voices.map((voice) => voice.name));
    const base = t`我的声音`;
    let name = base;
    for (let i = 2; names.has(name); i++) name = `${base} ${i}`;
    return {
      entry,
      origin: entry === "project" ? origin : null,
      epoch: currentCloneEpoch(),
      name,
      description: t`我的声音`,
    };
  }
  // Check the authoritative owner before reporting a lost acknowledgement.
  async function transfer(
    ticket: string,
    kind: "finish" | "accept" | "release",
  ) {
    const reply = await commands
      .listenControl(ticket, { kind })
      .catch(() => commands.listenSnapshot());
    if (reply && reply.ticket !== ticket) throw new Error("ticket changed");
    if (kind === "finish" && reply?.owner !== "listen") return reply;
    if (kind === "accept" && reply?.owner === "main") return reply;
    if (kind === "release" && (!reply || reply.owner === "closed")) return null;
    throw new Error("incomplete transfer");
  }
  async function receive(next: ListenSnapshot | null) {
    const current = session.remote;
    if (
      current &&
      next &&
      (current.ticket !== next.ticket || current.sequence > next.sequence)
    )
      return;
    if (!next || next.owner === "closed") {
      session.remote = null;
      return;
    }
    session.remote = next;
    setListenPlaybackBlocked(true);
    if (next.owner === "pending") {
      next = await transfer(next.ticket, "accept");
      session.remote = next;
    }
    if (next?.owner !== "main") return;
    // Keep the editable draft before releasing the ticket. A lost reply can
    // safely replay this step with the same batch or return a null snapshot.
    const epoch = session.defaults?.epoch;
    if (
      session.batch?.lastTicket !== next.ticket &&
      next.clips.length &&
      epoch != null &&
      epoch === currentCloneEpoch()
    ) {
      const sources = new Set(next.clips.map((c) => c.source_kind));
      captureAnalyticsEvent("voice_listen_handoff", {
        entry,
        source_kind:
          sources.size > 1 ? "mixed" : sources.has("mic") ? "mic" : "system",
        clips:
          next.clips.length === 1
            ? "1"
            : next.clips.length === 2
              ? "2"
              : "3_plus",
      });
      for (const source of sources) {
        captureAnalyticsEvent("voice_clone_source_selected", {
          entry,
          source_kind: source === "mic" ? "mic" : "system",
        });
      }
    }
    session.batch = receiveBatch(
      session.batch,
      next,
      session.defaults ?? { ...defaults(), epoch: null },
      (index) => t`第 ${index} 段`,
    );
    publish();
    session.remote = await transfer(next.ticket, "release");
  }
  async function sync(action: Action = "read") {
    if (session.picker || session.closing || session.batch?.plan) return;
    if (
      action === "open" &&
      (session.remote ||
        session.opening ||
        session.batch?.rows.length === MAX_TAKES)
    )
      return;
    if (action === "finish" && session.remote?.owner !== "listen") return;
    if (session.action) {
      // A refresh can be in flight when the user clicks Open or Stop.
      if (action !== "read" && session.action === "read")
        session.queued = action;
      return;
    }
    session.action = action;
    session.error = false;
    try {
      if (action === "open") {
        session.defaults = defaults();
        setListenPlaybackBlocked(true);
        publish();
        await stop();
        // A lost open reply can race a successfully created window.
        const next = await commands
          .openListen(MAX_TAKES - (session.batch?.rows.length ?? 0))
          .catch(() => commands.listenSnapshot());
        if (
          session.defaults.epoch !== null &&
          session.defaults.epoch === currentCloneEpoch()
        ) {
          captureAnalyticsEvent("voice_listen_window_result", {
            entry,
            outcome: next?.owner === "listen" ? "success" : "failed",
          });
        }
        if (!next) session.error = true;
        await receive(next);
      } else if (action === "finish" && session.remote) {
        publish();
        await receive(await transfer(session.remote.ticket, "finish"));
      } else {
        await receive(await commands.listenSnapshot());
      }
    } catch {
      session.error = true;
    } finally {
      session.action = undefined;
      if (!session.remote) {
        session.defaults = undefined;
        setListenPlaybackBlocked(false);
      }
      publish();
      const queued = session.queued;
      session.queued = undefined;
      if (queued) void sync(queued);
    }
  }

  // Events are invalidations only. Reading a full snapshot also covers gaps,
  // throttled windows and lost accept/release replies.
  const refresh = useEffectEvent(() => void sync());
  useEffect(() => {
    setSession(session);
    void session.checkSources();
    let live = true;
    const read = () => {
      if (live) refresh();
    };
    const unlisten = listen("listen-changed", read).catch(() => undefined);
    read();
    const timer = setInterval(() => {
      if (session.remote) read();
    }, 1200);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", read);
      void unlisten.then((stop) => stop?.());
    };
  }, [session, setSession]);

  function cancelImport() {
    const key = session.picker;
    if (!key) return;
    session.picker = undefined;
    publish();
    void commands.cancelVoiceReferenceImport(key).catch(() => {});
  }

  async function pick(dropped = false) {
    if (
      session.picker ||
      session.opening ||
      session.remote ||
      session.batch?.plan ||
      session.closing
    )
      return;
    const remaining = MAX_TAKES - (session.batch?.rows.length ?? 0);
    if (!remaining) return;
    const key = crypto.randomUUID();
    const initial = defaults();
    session.picker = key;
    session.failed = [];
    session.importError = "";
    publish();
    captureAnalyticsEvent("voice_clone_source_selected", {
      entry,
      source_kind: "file",
    });
    try {
      await stop();
      if (session.picker !== key) return;
      const result = await commands.pickVoiceReferenceAudio(dropped, key);
      const files: StagedReferenceAudio[] = [];
      for (const item of result) {
        if (item.kind === "cancelled") continue;
        const clip = item.kind === "ready" ? item.clip : null;
        const file =
          item.kind === "ready" ? item.clip.file_name : item.file_name;
        const over =
          files.length >= remaining || (item.kind === "failed" && item.limit);
        if (initial.epoch !== null && initial.epoch === currentCloneEpoch())
          captureAnalyticsEvent("voice_reference_import_result", {
            outcome:
              session.picker !== key
                ? "cancelled"
                : clip && !over
                  ? "success"
                  : "failed",
            format: audioFormat(file),
            duration_bucket: durationBucket(clip?.duration),
            reason: clip && !over ? undefined : over ? "limit" : "format",
          });
        if (clip && (over || session.picker !== key))
          void commands.discardVoiceReferenceAudio(clip.audio).catch(() => {});
        if (session.picker !== key) continue;
        if (clip && !over) files.push(clip);
        else session.failed.push(file);
      }
      if (session.picker !== key) return;
      session.batch = appendTakes(
        session.batch,
        files,
        initial,
        (index) => t`第 ${index} 段`,
      );
    } catch (error) {
      if (session.picker === key)
        session.importError =
          error === "batch_limit"
            ? t`一次最多选择 8 个文件。`
            : t`无法读取录音。请选择 25 MiB 以内、时长不超过 10 分钟的有效音频。`;
    } finally {
      if (session.picker === key) {
        session.picker = undefined;
        publish();
      }
    }
  }

  async function remove(row: ListenRow) {
    if (
      !batch ||
      batch.plan ||
      session.remote ||
      session.picker ||
      session.closing ||
      !batch.rows.includes(row)
    )
      return;
    if (batch.rows.length === 1) return close();
    session.closing = true;
    publish();
    try {
      await stop().catch(() => {});
      removeTake(batch, row);
      await releaseRows(commands, [row]);
    } finally {
      session.closing = false;
      publish();
    }
  }

  async function close() {
    if (
      !batch ||
      session.batch !== batch ||
      session.closing ||
      batch.plan?.busy ||
      session.remote
    )
      return;
    session.closing = true;
    publish();
    try {
      await stop().catch(() => {});
      await releaseBatch(commands, batch);
      session.batch = null;
      session.failed = [];
      session.importError = "";
    } finally {
      session.closing = false;
      publish();
    }
  }
  async function write(batch: ListenBatch) {
    const primary = batch.rows.find((row) => row.clip.id === batch.primary);
    if (
      !batch.plan &&
      canSave(batch) &&
      batch.epoch !== null &&
      batch.epoch === currentCloneEpoch()
    ) {
      for (const row of batch.rows) {
        if (!row.include) continue;
        const { clip } = row;
        const edited = clip.selected.audio !== clip.original.audio;
        captureAnalyticsEvent("voice_reference_ready", {
          source_kind: clip.source_kind,
          edited,
          processed: edited,
          recommended_offered: !!row.offered,
          recommended_accepted: row.recommendedAudio === clip.selected.audio,
          quality: row.quality ?? "unknown",
          text_source: row.fromAsr ? "asr" : "manual",
        });
      }
    }
    const attempts = primary?.attempts ?? 0;
    const accepted =
      attempts === 1 && !!primary?.clip.played && !primary.previewStale;
    await saveBatch(
      commands,
      batch,
      publish,
      () =>
        batch.epoch !== null && batch.epoch === currentCloneEpoch()
          ? {
              quality: primary?.quality ?? "unknown",
              first_attempt_accepted: accepted,
              retry_bucket:
                attempts < 2
                  ? "0"
                  : attempts === 2
                    ? "1"
                    : attempts === 3
                      ? "2"
                      : "3_plus",
            }
          : null,
      () => stop().catch(() => {}),
    );
  }
  async function save() {
    if (
      !batch ||
      session.batch !== batch ||
      session.closing ||
      session.remote ||
      batch.plan?.busy
    )
      return;
    if (!savedVoiceId(batch)) {
      if (!canSave(batch)) return;
      await write(batch);
      if (
        batch.plan?.failed &&
        batch.epoch !== null &&
        batch.epoch === currentCloneEpoch()
      ) {
        captureAnalyticsEvent("voice_clone_save_blocked", {
          reason: batch.plan.failed,
          partial: !!batch.plan.voice,
        });
      }
    }
    const voiceId = savedVoiceId(batch);
    if (!voiceId || session.batch !== batch) return;
    const values = workspace("voices");
    const receipt: SavedClone = {
      voiceId,
      origin: batch.origin,
      unheard: !!batch.plan?.unheard,
    };
    values.savedClone = receipt;
    try {
      await navigate({
        to: "/voices",
        search: { library: "library" },
        replace: true,
      });
    } catch {
      // The completed plan remains retryable without repeating any write.
    }
    if (router.state.location.pathname.replace(/\/$/, "") === "/voices")
      await close();
    else if (values.savedClone === receipt) delete values.savedClone;
  }
  return { session, sync, close, save, pick, cancelImport, remove };
}
export type ListenHandoff = ReturnType<typeof useListenHandoff>;

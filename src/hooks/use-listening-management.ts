import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ListeningBatch_Serialize as Batch,
  type BatchEdit,
  commands,
  type ListeningLibrary_Serialize as Library,
  type ListeningBookmark,
} from "@/lib/bindings";
import {
  chapterPlaybackIntent,
  requestChapterPlayback,
} from "@/lib/chapter-playback";
import {
  preferencesChanged,
  resumeListeningBatch,
  setPreparationContext,
  stopListeningBatch,
  suspendPreparation,
} from "@/lib/listening-ahead";
import { startListeningRange } from "@/lib/listening-batch-start";
import {
  captureAnalyticsEvent,
  type QueueAction,
  trackQueueAction,
} from "@/lib/telemetry";
import type { ChapterPlayerSession } from "./use-chapter-player";
import { writePosition } from "./use-listening-bookmark";
import type { QueueWorkspace } from "./use-playback-queue";

const aheadPresets: Record<number, "off" | "one" | "three" | "five"> = {
  0: "off",
  1: "one",
  3: "three",
  5: "five",
};

export type ListeningManagement = {
  activeRunId?: string;
  libraryReady: boolean;
  playable: Set<string>;
  resumable: ReadonlySet<string>;
  history: Library["history"];
  ahead: number;
  playing: boolean;
  busy: boolean;
  error: string | null;
  refresh: () => void;
  act: (
    chapterId: string,
    action:
      | "play"
      | "restart"
      | "resume"
      | "listen"
      | "prepare"
      | "range"
      | BatchEdit["kind"]
      | "finish"
      | "reset"
      | "pause"
      | "continue",
    count?: number,
  ) => Promise<boolean>;
  rangeStart?: string;
  setAhead: (count: number) => void;
};

type Choose = (
  id: string,
  options: Pick<QueueWorkspace, "projectId" | "mode"> & {
    restart?: boolean;
    bookmark?: ListeningBookmark;
    prepare?: boolean;
  },
) => Promise<boolean | "missing" | undefined>;

export function useListeningManagement(
  workspace: QueueWorkspace | undefined,
  player: ChapterPlayerSession,
  current: Batch | null,
  refreshBatch: () => Promise<void>,
  choose: Choose,
  open: boolean,
  setOpen: (value: boolean) => void,
  clearError: () => void,
): ListeningManagement | undefined {
  const { t } = useLingui();
  const project = workspace?.projectId;
  const mode = workspace?.mode;
  const scope = JSON.stringify([project, mode]);
  const [snapshot, setSnapshot] = useState<{ scope: string; data: Library }>();
  const library = snapshot?.scope === scope ? snapshot.data : undefined;
  const playable = useMemo(() => new Set(library?.playable ?? []), [library]);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rangeStart, setRangeStart] = useState<string>();
  const pending = useRef(false);
  const session = useRef(0);
  const reads = useRef(0);
  const target = player.state.target;
  const batch = current?.projectId === project ? current : null;
  const resumable = useMemo(() => {
    if (!batch || batch.mode !== mode || batch.status !== "running")
      return playable;
    const available = new Set(playable);
    const active = new Map(
      batch.chapters.map((item) => [item.chapterId, item]),
    );
    for (const { chapterId, bookmark } of library?.history ?? []) {
      const item = active.get(chapterId);
      if (bookmark && item?.runId === bookmark.runId && item.stage !== "failed")
        available.add(chapterId);
    }
    return available;
  }, [playable, library, batch, mode]);
  const refresh = useCallback(() => {
    if (!project || !mode) return;
    const serial = ++reads.current;
    void commands
      .listeningLibrary(project, mode)
      .then((data) => {
        if (serial !== reads.current) return;
        if (!data || !Array.isArray(data.history))
          throw new Error("Invalid library");
        setSnapshot({ scope, data });
        setFailed(false);
      })
      .catch(() => {
        if (serial === reads.current) setFailed(true);
      });
  }, [project, mode, scope]);
  useEffect(() => {
    if (!open) setRangeStart(undefined);
  }, [open]);
  useEffect(() => {
    pending.current = false;
    setBusy(false);
    setRangeStart(undefined);
    setError(null);
    setFailed(false);
    function update(e: Event) {
      if ((e as CustomEvent<string>).detail === project) refresh();
    }
    window.addEventListener("listening-history", update);
    return () => {
      session.current++;
      reads.current++;
      window.removeEventListener("listening-history", update);
    };
  }, [project, refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when a recording or current position changes.
  useEffect(() => {
    refresh();
  }, [
    refresh,
    workspace?.recordingRevision,
    batch?.id,
    batch?.ready,
    target?.runId,
    player.state.playing,
    open,
  ]);
  useEffect(() => {
    if (workspace)
      setPreparationContext(workspace.projectId, workspace.configuration);
  }, [workspace]);
  if (!workspace) return;
  const { projectId, configuration, narrator } = workspace;
  async function run(operation: () => Promise<void>, action?: QueueAction) {
    if (pending.current) return false;
    const serial = session.current;
    pending.current = true;
    setBusy(true);
    setError(null);
    clearError();
    try {
      if (action) await trackQueueAction(action, operation);
      else await operation();
      if (serial === session.current) {
        refresh();
        void refreshBatch();
      }
      return true;
    } catch (reason) {
      if (serial === session.current)
        setError(
          reason === "busy"
            ? t`生成资源正忙，请稍后重试`
            : reason === "conflict"
              ? t`队列已有变化，请刷新后重试`
              : reason === "settings"
                ? t`请先检查本书朗读设置`
                : t`操作失败，请检查章节与朗读设置后重试`,
        );
      return false;
    } finally {
      if (serial === session.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }
  const act: ListeningManagement["act"] = async (
    chapterId,
    action,
    count = 1,
  ) => {
    if (action === "range") {
      setRangeStart(chapterId);
      setOpen(true);
      return true;
    }
    if (action === "play" || action === "restart" || action === "resume") {
      clearError();
      setError(null);
      const entry = library?.history.find((h) => h.chapterId === chapterId);
      const same =
        player.state.active &&
        target?.projectId === projectId &&
        target.chapterId === chapterId;
      const resume =
        action === "resume" || (action === "play" && !same && !entry?.finished);
      const bookmark = resume ? (entry?.bookmark ?? undefined) : undefined;
      const result = await choose(chapterId, {
        projectId,
        mode: workspace.mode,
        bookmark,
        restart: action === "restart",
        prepare: action === "play" && !!library && !failed,
      });
      if (result !== "missing") return !!result;
      action = "listen";
    }
    const kind = action;
    if (kind === "finish" || kind === "reset") {
      return run(async () => {
        await writePosition(() =>
          commands.listeningChange(projectId, { kind, chapterId }),
        );
        captureAnalyticsEvent("listening_history_changed", { action: kind });
      });
    }
    return run(async () => {
      if (kind === "pause") {
        if (!batch) throw "conflict";
        await stopListeningBatch(projectId, batch.id);
        return;
      }
      const needsSettings =
        kind !== "clear" && kind !== "remove" && kind !== "skip";
      if (needsSettings && !workspace.settingsReady) throw "settings";
      if (kind === "continue") {
        if (!batch) throw "conflict";
        await resumeListeningBatch(projectId, batch.id, configuration);
        return;
      }
      if (
        kind === "clear" ||
        kind === "skip" ||
        kind === "remove" ||
        kind === "retry" ||
        kind === "retry_failed"
      ) {
        if (!batch) throw "conflict";
        if (kind === "clear") suspendPreparation(projectId);
        await commands.listeningBatchEdit(
          projectId,
          batch.id,
          kind === "clear" || kind === "retry_failed"
            ? { kind }
            : { kind, chapterId },
        );
        return;
      }
      if (!Number.isInteger(count) || count < 1) throw "conflict";
      const listen = kind === "listen";
      // Explicit edits can extend a finished plan. A fresh range starts a new one.
      const newRange = listen || kind === "prepare";
      const plan = newRange && batch?.status === "finished" ? null : batch;
      if (plan && plan.mode !== workspace.mode) throw "settings";
      const intent = listen ? requestChapterPlayback() : undefined;
      const priority = {
        listen: "now",
        prepare: "append",
        now: "now",
        next: "next",
        append: "append",
      } as const;
      const receipt = plan
        ? await commands.listeningBatchEdit(projectId, plan.id, {
            kind: priority[kind],
            chapterId,
            count,
          })
        : await startListeningRange({
            projectId,
            firstChapterId: chapterId,
            narrator,
            configuration,
            target: { kind: "prepare_range", count },
          });
      if (listen && intent === chapterPlaybackIntent()) {
        if (plan) await refreshBatch();
        if (intent !== chapterPlaybackIntent()) return;
        const at = receipt.chapters.findIndex(
          (item) => item.chapterId === chapterId,
        );
        if (at < 0 || !player.followPrepared) throw "conflict";
        player.followPrepared(projectId, receipt.id, at, chapterId);
      }
    }, kind);
  };
  return {
    activeRunId: target?.runId,
    libraryReady: !!library && !failed,
    playable,
    resumable,
    history: library?.history ?? [],
    ahead: library?.ahead ?? 0,
    playing: player.state.playing,
    busy,
    refresh: () => {
      setError(null);
      refresh();
      void refreshBatch();
    },
    rangeStart,
    act,
    error: error ?? (failed ? t`无法读取收听记录，请重试` : null),
    setAhead: (count) => {
      void run(async () => {
        await commands.listeningChange(projectId, { kind: "ahead", count });
        preferencesChanged(projectId);
        captureAnalyticsEvent("listening_ahead_changed", {
          window: aheadPresets[count] ?? "custom",
        });
      });
    },
  };
}

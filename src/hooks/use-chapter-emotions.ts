import { Channel } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  type AnalysisSnapshot,
  type ByteRange,
  type ChapterEmotions,
  commands,
  type EmotionProgress,
  type EmotionScope,
} from "@/lib/bindings";
import { analysisFailure, type EmotionFailure } from "@/lib/chapter-emotions";

type Request = {
  target: EmotionScope;
  progress?: EmotionProgress;
  stop?: "pending" | "failed";
  error?: EmotionFailure;
};

type View = {
  scope: string;
  results?: ChapterEmotions;
  expanded: boolean;
  request?: Request;
};

function key(range: ByteRange): string {
  return `${range.start}:${range.end}`;
}

export type EmotionView = ReturnType<typeof useChapterEmotions>;

/** The host owns the result set. A fresh scope invalidates both reads and progress events. */
export function useChapterEmotions(snapshot: AnalysisSnapshot | null) {
  const source = snapshot?.binding;
  const [attempt, setAttempt] = useState(0);
  const scope = JSON.stringify([
    source,
    snapshot?.revision,
    snapshot?.versionId,
    attempt,
  ]);
  const [view, setView] = useState<View>();
  const current = view?.scope === scope ? view : undefined;
  const active = useRef<string | null>(null);
  const rows = current?.results?.rows;
  const byRange = useMemo(
    () => new Map(rows?.map((row) => [key(row.range), row])),
    [rows],
  );
  const restore = useEffectEvent(() =>
    snapshot
      ? commands.chapterEmotions(snapshot.binding, snapshot.revision)
      : null,
  );

  useEffect(() => {
    let live = true;
    setView(undefined);
    restore()?.then(
      (results) => {
        if (live) setView({ scope, results, expanded: false });
      },
      () => {
        if (live)
          setView({
            scope,
            expanded: true,
            request: { target: { kind: "chapter" }, error: "read" },
          });
      },
    );
    return () => {
      live = false;
      const id = active.current;
      active.current = null;
      if (id) void commands.cancelEmotionAnalysis(id).catch(() => {});
    };
  }, [scope]);

  function updateRequest(id: string, patch: Partial<Request>) {
    if (active.current !== id) return;
    setView((old) =>
      old?.request && old.scope === scope
        ? { ...old, request: { ...old.request, ...patch } }
        : old,
    );
  }

  async function analyze(target: EmotionScope, refresh = false) {
    if (!current || !snapshot || !source || active.current) return;
    const chapter = target.kind === "chapter";
    if (!refresh && chapter && current.results?.complete) {
      setView({ ...current, expanded: true, request: undefined });
      return;
    }
    const id = crypto.randomUUID();
    active.current = id;
    setView({
      ...current,
      expanded: chapter || current.expanded,
      request: { target },
    });
    const progress = new Channel<EmotionProgress>();
    progress.onmessage = (value) => updateRequest(id, { progress: value });
    try {
      const results = await commands.analyzeEmotions(
        id,
        { source, revision: snapshot.revision, scope: target },
        refresh,
        progress,
      );
      if (active.current === id)
        setView((old) => old && { ...old, results, request: undefined });
    } catch (error) {
      if (active.current !== id) return;
      if (error === "cancelled") {
        setView(
          (old) =>
            old && {
              ...old,
              request: undefined,
              expanded: old.expanded && !!old.results?.rows.length,
            },
        );
      } else {
        updateRequest(id, { error: analysisFailure(error) });
      }
    } finally {
      if (active.current === id) active.current = null;
    }
  }

  async function stop() {
    const id = active.current;
    if (!id) return;
    // A successful stop request can race with commit. Only the original command
    // knows whether results were published.
    updateRequest(id, { stop: "pending" });
    try {
      await commands.cancelEmotionAnalysis(id);
    } catch {
      updateRequest(id, { stop: "failed" });
    }
  }

  const request = current?.request;
  return {
    ready: !!current,
    busy: !!request && !request.error,
    request,
    rows,
    expanded: current?.expanded,
    get: (range: ByteRange) => byRange.get(key(range)),
    isTarget: (range: ByteRange) =>
      !!request &&
      request.target.kind !== "chapter" &&
      key(request.target.range) === key(range),
    analyze,
    stop,
    retryRead: () => setAttempt((n) => n + 1),
    expand: () => setView((old) => old && { ...old, expanded: true }),
    dismiss: () =>
      setView(
        (old) =>
          old && {
            ...old,
            expanded: false,
            request:
              old.request?.target.kind === "chapter" ? undefined : old.request,
          },
      ),
  };
}

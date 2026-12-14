import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ByteRange,
  type ChapterAudioMode,
  commands,
  events,
  type NarrationCue,
  type NarrationStyleOverride,
  type StyleChangeReport,
  type StyleRedoOutcome,
} from "@/lib/bindings";

export function styleRangeKey(range: ByteRange): string {
  return `${range.start}:${range.end}`;
}

export interface NarrationStyleNotice {
  rangeKey: string;
  redo: StyleRedoOutcome;
  redoUnits: number;
  unsupportedVoices: string[];
}

export interface ChapterNarrationStyles {
  ready: boolean;
  saving: boolean;
  error: boolean;
  notice: NarrationStyleNotice | null;
  get: (range: ByteRange | undefined) => NarrationCue | null;
  set: (
    range: ByteRange,
    cue: NarrationCue | null,
  ) => Promise<StyleChangeReport | null>;
}

export function useChapterNarrationStyles(
  projectId: string,
  chapterId: string,
  enabled: boolean,
  mode: ChapterAudioMode,
): ChapterNarrationStyles {
  const ready = enabled && isTauri();
  const [overrides, setOverrides] = useState<NarrationStyleOverride[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState<NarrationStyleNotice | null>(null);
  const targetRef = useRef({ projectId, chapterId });
  targetRef.current = { projectId, chapterId };
  const readToken = useRef(0);
  const saveToken = useRef(0);

  const reload = useCallback(() => {
    if (!ready) {
      setOverrides([]);
      return;
    }
    const token = ++readToken.current;
    const snapshot = { projectId, chapterId };
    void commands
      .chapterNarrationStyles(projectId, chapterId)
      .then((rows) => {
        if (
          readToken.current !== token ||
          targetRef.current.projectId !== snapshot.projectId ||
          targetRef.current.chapterId !== snapshot.chapterId
        ) {
          return;
        }
        setOverrides(rows);
      })
      .catch(() => {
        // Preserve last known overrides on transient read failures.
      });
  }, [ready, projectId, chapterId]);

  useEffect(() => {
    readToken.current += 1;
    saveToken.current += 1;
    setOverrides([]);
    setSaving(false);
    setError(false);
    setNotice(null);
    reload();
  }, [reload]);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    let stop: (() => void) | undefined;
    void events.chapterNarrationStyleChanged
      .listen((event) => {
        if (!active) return;
        if (
          event.payload.projectId === projectId &&
          event.payload.chapterId === chapterId
        ) {
          reload();
        }
      })
      .then((unlisten) => {
        if (active) stop = unlisten;
        else unlisten();
      })
      .catch(() => {});
    return () => {
      active = false;
      stop?.();
    };
  }, [ready, projectId, chapterId, reload]);

  const byRange = useMemo(() => {
    const map = new Map<string, NarrationCue>();
    for (const item of overrides) {
      map.set(styleRangeKey(item.range), item.cue);
    }
    return map;
  }, [overrides]);

  const get = useCallback(
    (range: ByteRange | undefined): NarrationCue | null =>
      range ? (byRange.get(styleRangeKey(range)) ?? null) : null,
    [byRange],
  );

  const set = useCallback(
    async (
      range: ByteRange,
      cue: NarrationCue | null,
    ): Promise<StyleChangeReport | null> => {
      if (!ready) return null;
      const snapshot = { projectId, chapterId };
      const token = ++saveToken.current;
      setSaving(true);
      setError(false);
      try {
        const report = await commands.setChapterNarrationStyle(
          projectId,
          chapterId,
          range,
          cue,
          mode,
        );
        if (
          targetRef.current.projectId !== snapshot.projectId ||
          targetRef.current.chapterId !== snapshot.chapterId
        ) {
          return report;
        }
        if (saveToken.current === token) {
          readToken.current += 1;
          setOverrides(report.overrides);
          setNotice({
            rangeKey: styleRangeKey(range),
            redo: report.redo,
            redoUnits: report.redoUnits,
            unsupportedVoices: report.unsupportedVoices,
          });
        }
        return report;
      } catch {
        if (
          saveToken.current === token &&
          targetRef.current.projectId === snapshot.projectId &&
          targetRef.current.chapterId === snapshot.chapterId
        ) {
          setError(true);
          setNotice(null);
        }
        return null;
      } finally {
        if (saveToken.current === token) {
          setSaving(false);
        }
      }
    },
    [ready, projectId, chapterId, mode],
  );

  return {
    ready,
    saving,
    error,
    notice,
    get,
    set,
  };
}

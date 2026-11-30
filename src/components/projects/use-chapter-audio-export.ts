import { useEffect, useRef, useState } from "react";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import { type ChapterExportView, commands } from "@/lib/bindings";
import { exportableVersion } from "@/lib/chapter-audio";
import { useWorkspaceState } from "@/lib/desktop-session";

/** Export follows the chosen version and samples the ongoing export by job id. */
export function useChapterAudioExport(audio: ChapterAudio) {
  const [exported, setExported] = useWorkspaceState<ChapterExportView | null>(
    audio.projectId,
    "chapterWavExport",
    null,
  );
  const [exportStarting, setExportStarting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const startInFlight = useRef(false);
  const cancelInFlight = useRef(false);
  const exportId = exported?.status === "running" ? exported.id : null;
  useEffect(() => {
    if (!exportId) return;
    let alive = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const view = await commands.chapterAudioExportStatus(exportId);
        if (!alive) return;
        setExported(view);
        setExportFailed(false);
        if (view.status !== "running") {
          cancelInFlight.current = false;
          setCancelling(false);
          return;
        }
      } catch {
        if (!alive) return;
        setExportFailed(true);
      }
      timer = window.setTimeout(() => void poll(), 200);
    };
    void poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [exportId, setExported]);
  const exportStatus =
    audio.pending && !audio.viewing ? audio.priorComplete : audio.status;
  const exportable =
    !!exportStatus &&
    exportableVersion(exportStatus) &&
    !exportStatus.arrangement.stale &&
    !exportStarting &&
    !exportId;

  const startExport = async () => {
    if (!exportStatus || !exportable || startInFlight.current) return;
    startInFlight.current = true;
    setExportStarting(true);
    const previousFailure = exportFailed;
    setExportFailed(false);
    try {
      const next = await commands.chapterAudioExport(
        audio.projectId,
        exportStatus.run.id,
      );
      if (next) setExported(next);
      else setExportFailed(previousFailure);
    } catch {
      setExported(null);
      setExportFailed(true);
    } finally {
      startInFlight.current = false;
      setExportStarting(false);
    }
  };

  async function cancelExport() {
    if (!exportId || cancelInFlight.current) return;
    cancelInFlight.current = true;
    setCancelling(true);
    try {
      await commands.chapterAudioExportCancel(exportId);
    } catch {
      cancelInFlight.current = false;
      setCancelling(false);
      setExportFailed(true);
    }
  }

  return {
    exported,
    exportStatus,
    exportable,
    exportFailed,
    exportStarting,
    cancelling,
    startExport,
    cancelExport,
  };
}

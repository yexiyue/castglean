import { useEffect, useRef, useState } from "react";
import {
  commands,
  type ChapterExportView_Serialize as ExportView,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";

type Problem = "busy" | "conflict" | "start" | "status" | "cancel" | "reveal";
type Action = "start" | "cancel" | "reveal";

/** The host owns the file and the task. Keep its receipt when switching pages. */
export function useChapterWavExport(projectId: string) {
  const [job, setJob] = useWorkspaceState<ExportView | null>(
    projectId,
    "chapterWavExport",
    null,
  );
  const [problem, setProblem] = useState<{
    runId: string;
    reason: Problem;
  } | null>(null);
  const [pending, setPending] = useState<{
    runId: string;
    action: Action;
  } | null>(null);
  const inFlight = useRef(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const running = job?.status === "running" ? job : null;
  const watchId = problem?.reason === "status" ? null : running?.id;
  const runId = running?.runId;

  useEffect(() => {
    if (!watchId || !runId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(id: string, runId: string) {
      try {
        const next = await commands.chapterAudioExportStatus(id);
        if (!live) return;
        if (next.id !== id || next.runId !== runId) throw new Error();
        setJob((current) => (current?.id === id ? next : current));
        if (next.status === "running") {
          timer = setTimeout(() => void read(id, runId), 250);
        } else {
          setProblem(null);
        }
      } catch (error) {
        if (!live) return;
        if (error === "not_found") {
          setJob(null);
          setProblem({ runId, reason: "start" });
        } else {
          setProblem({ runId, reason: "status" });
        }
      }
    }
    void read(watchId, runId);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [watchId, runId, setJob]);

  async function perform(action: Action, runId: string) {
    if (inFlight.current || (action === "start" && running)) return;
    inFlight.current = true;
    setPending({ action, runId });
    try {
      if (action === "start") {
        const next = await commands.chapterAudioExport(projectId, runId);
        // Closing the picker leaves any previous receipt intact.
        if (!next) return;
        setJob(next);
      } else if (job?.runId === runId) {
        if (action === "cancel") {
          await commands.chapterAudioExportCancel(job.id);
          setCancellingId(job.id);
        } else await commands.chapterAudioExportReveal(job.id);
      }
      setProblem(null);
    } catch (error) {
      const reason =
        action === "start" && (error === "busy" || error === "conflict")
          ? error
          : action;
      setProblem({ runId, reason });
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  return {
    job,
    problem,
    pending,
    perform,
    cancelling: running?.id === cancellingId,
    recheck: () => setProblem(null),
  };
}

import { useEffect, useRef, useState } from "react";
import {
  commands,
  events,
  type ChapterAudioRunView_Serialize as Run,
} from "@/lib/bindings";
import { chapterAudioActive, hasCompleteAudio } from "@/lib/chapter-audio";

async function readRuns(projectId: string, chapterId?: string) {
  if (!chapterId) {
    const tasks = await commands.chapterAudioRecentTasks(projectId);
    return tasks.map(({ run }) => run);
  }
  // Only inspect the chosen chapter. Older adopted takes can be outside the
  // recent task window and need not be the newest attempt for either mode.
  const statuses = await Promise.all(
    (["narrator", "multi_role"] as const).map((mode) =>
      commands.chapterAudioStatus(projectId, chapterId, mode, null, true),
    ),
  );
  return statuses.flatMap((status) =>
    status?.run.chapterId === chapterId &&
    status.run.adoption === "adopted" &&
    !status.arrangement.stale &&
    hasCompleteAudio(status)
      ? [status.run]
      : [],
  );
}

/** Only mounted while results are visible. The host owns membership and order. */
export function useProductionRuns(projectId: string, chapterId?: string) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [failed, setFailed] = useState(false);
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true;
    let reading = false;
    let dirty = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Map<string, Run>();
    setFailed(false);

    async function read() {
      if (!live || reading) return;
      clearTimeout(timer);
      reading = true;
      dirty = false;
      try {
        const tasks = await readRuns(projectId, chapterId);
        if (!live) return;
        const snapshot = tasks
          .filter((run) => run.projectId === projectId)
          .map((run) => {
            const current = seen.get(run.id);
            return current && current.revision > run.revision ? current : run;
          });
        seen.clear();
        for (const run of snapshot) seen.set(run.id, run);
        setRuns(snapshot);
        setFailed(false);
      } catch {
        if (live) setFailed(true);
      } finally {
        reading = false;
        if (
          live &&
          (dirty ||
            !stop ||
            Array.from(seen.values()).some((run) =>
              chapterAudioActive(run.status),
            ))
        ) {
          timer = setTimeout(read, dirty ? 150 : 5000);
        }
      }
    }

    reload.current = () => {
      setFailed(false);
      void read();
    };
    const subscription = events.chapterAudioUpdate.listen(
      ({ payload: run }) => {
        if (!live || run.projectId !== projectId) return;
        if (chapterId) {
          if (run.chapterId === chapterId && !chapterAudioActive(run.status)) {
            if (reading) dirty = true;
            else void read();
          }
          return;
        }
        const previous = seen.get(run.id);
        if (previous && previous.revision > run.revision) return;
        seen.set(run.id, run);
        if (previous) {
          setRuns(
            (current) =>
              current?.map((item) => (item.id === run.id ? run : item)) ?? null,
          );
        }
        // New, resumed and finished tasks can change the five rows in the snapshot.
        if (
          !previous ||
          previous.adoption !== run.adoption ||
          chapterAudioActive(previous.status) !== chapterAudioActive(run.status)
        ) {
          if (reading) dirty = true;
          else void read();
        }
      },
    );
    void subscription.then(
      (unlisten) => {
        if (!live) {
          unlisten();
          return;
        }
        stop = unlisten;
        void read();
      },
      () => void read(),
    );
    return () => {
      live = false;
      clearTimeout(timer);
      stop?.();
    };
  }, [projectId, chapterId]);

  return { runs, failed, refresh: () => reload.current() };
}

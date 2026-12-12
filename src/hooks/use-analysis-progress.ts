import { useEffect, useState } from "react";
import {
  type AnalysisProgressTarget,
  commands,
  type Progress_Serialize,
} from "@/lib/bindings";

// Keep the target stable while reading. A new target invalidates both the last
// observation and any response still in flight.
export function useAnalysisProgress(
  target: AnalysisProgressTarget | null,
  active: boolean,
  sequence?: number,
) {
  const [observation, setObservation] = useState<{
    target: AnalysisProgressTarget;
    progress: Progress_Serialize | null;
    readFailed: boolean;
  }>();
  const current = observation?.target === target ? observation : undefined;
  // The assistant may accept a tool later in the turn. Once a job is visible,
  // its updates are independent of the conversation stream.
  const waitForTurn = sequence !== undefined;
  const watch = current?.progress ? undefined : sequence;

  useEffect(() => {
    if (!target) return;
    void watch;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const value = await commands.chapterAnalysisProgress(target);
        if (!live) return;
        setObservation({ target, progress: value, readFailed: false });
      } catch (error) {
        if (!live) return;
        // A missing assistant job waits for the next turn event. A transient
        // read failure keeps the last observation and retries only the read.
        if (target.type === "assistant" && error === "not_found") {
          setObservation({ target, progress: null, readFailed: false });
          if (waitForTurn) return;
        } else {
          setObservation((last) => ({
            target,
            progress: last?.target === target ? last.progress : null,
            readFailed: true,
          }));
        }
      }
      if (active) timer = setTimeout(read, 800);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [target, active, watch, waitForTurn]);

  return current ?? { progress: null, readFailed: false };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { useBindingOperations } from "@/hooks/use-binding-operations";
import { type BindingStateView_Serialize, commands } from "@/lib/bindings";

/** Use the latest completed edit in preference to an older in-flight read. */
export function useChapterVoiceBindings(projectId: string) {
  const operations = useBindingOperations(projectId);
  const [bindings, setBindings] = useState<BindingStateView_Serialize[]>([]);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(true);
  const sequence = useRef(0);
  const seenCompletion = useRef(operations.completion);

  const refresh = useCallback(async () => {
    const token = ++sequence.current;
    const generation = operations.completion;
    const current = () =>
      token === sequence.current && generation === operations.completion;
    setReading(true);
    try {
      const next = await commands.voiceBindingBindings(projectId);
      if (!current()) return;
      setBindings(next);
      setFailed(false);
    } catch {
      if (current()) setFailed(true);
    } finally {
      if (current()) setReading(false);
    }
  }, [projectId, operations]);

  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);
  const latest = operations.latest;
  useEffect(() => {
    if (latest && operations.completion !== seenCompletion.current) {
      seenCompletion.current = operations.completion;
      setBindings(latest.bindings);
      setFailed(false);
      setReading(false);
    }
  }, [latest, operations]);

  return { bindings, operations, reading, failed, refresh };
}

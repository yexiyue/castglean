import { useState } from "react";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import type { CloneEntry } from "@/lib/bindings";

export function useCandidateMutation(
  id: string,
  name: string,
  stop: () => Promise<void>,
  entry?: CloneEntry,
) {
  const operations = useStudioOperations();
  const [stopFailed, setStopFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const operation = operations.candidates.get(id);
  const auditionPending = operations.hasCandidateAudition(id);
  const save = async () => {
    setStopFailed(false);
    setSaveFailed(false);
    const result = await operations.startCandidate(
      id,
      name,
      "save",
      undefined,
      entry,
    );
    if (result.error) setSaveFailed(true);
  };
  const remove = async (onRemoved: () => void) => {
    setStopFailed(false);
    setSaveFailed(false);
    try {
      await stop();
      const result = await operations.startCandidate(
        id,
        name,
        "remove",
        onRemoved,
      );
      return result.ok;
    } catch {
      setStopFailed(true);
      return false;
    }
  };
  return { operation, auditionPending, stopFailed, saveFailed, save, remove };
}

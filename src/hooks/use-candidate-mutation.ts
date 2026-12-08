import { useState } from "react";
import { useStudioOperations } from "@/hooks/use-studio-operations";

export function useCandidateMutation(
  id: string,
  name: string,
  stop: () => Promise<void>,
) {
  const operations = useStudioOperations();
  const [stopFailed, setStopFailed] = useState(false);
  const operation = operations.candidates.get(id);
  const auditionPending = operations.hasCandidateAudition(id);
  const save = () => {
    setStopFailed(false);
    void operations.startCandidate(id, name, "save");
  };
  const remove = async (onRemoved: () => void) => {
    setStopFailed(false);
    try {
      await stop();
      const started = await operations.startCandidate(
        id,
        name,
        "remove",
        onRemoved,
      );
      return started && !operations.candidates.has(id);
    } catch {
      setStopFailed(true);
      return false;
    }
  };
  return { operation, auditionPending, stopFailed, save, remove };
}

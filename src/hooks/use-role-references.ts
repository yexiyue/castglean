import { useEffect, useState } from "react";
import { commands, type ReferenceSet } from "@/lib/bindings";

export function useRoleReferences(
  id: string | undefined,
  bindingKey: string,
  frozen: boolean,
) {
  const [attempt, setAttempt] = useState(0);
  const scope = JSON.stringify([id, bindingKey, attempt]);
  const [result, setResult] = useState<{
    scope: string;
    set: ReferenceSet | null;
  }>();
  useEffect(() => {
    if (!id) {
      setResult(undefined);
      return;
    }
    let active = true;
    void commands.referenceSet(id).then(
      (set) => {
        if (active) setResult({ scope, set });
      },
      () => {
        if (active) setResult({ scope, set: null });
      },
    );
    return () => {
      active = false;
    };
  }, [id, scope]);
  const set = id && result?.scope === scope ? result.set : undefined;
  return {
    loading: !!id && set === undefined,
    // A missing manifest must not turn an existing versioned binding into
    // a one-click legacy model change.
    failed: set === null || (frozen && set?.revision === 0),
    versions: set?.revision ? set : undefined,
    retry() {
      setAttempt((value) => value + 1);
    },
  };
}

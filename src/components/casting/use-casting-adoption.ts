import { useState } from "react";
import { bindingWriteFailure } from "@/lib/binding-operations";
import { type BindingTarget, commands } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";

type Adoption =
  | {
      kind: "binding";
      args: Parameters<typeof commands.voiceBindingAdoptBinding>;
    }
  | {
      kind: "profile";
      args: Parameters<typeof commands.voiceBindingAdoptProfile>;
    }
  | { kind: "design"; args: Parameters<typeof commands.castingAdoptDesign> };

type Recovery =
  | { kind: "unknown"; request: Adoption }
  | { kind: "rejected" | "read" };

async function submit(
  request: Adoption,
): Promise<"saved" | "savedWithoutBinding"> {
  switch (request.kind) {
    case "binding":
      await commands.voiceBindingAdoptBinding(...request.args);
      return "saved";
    case "profile":
      await commands.voiceBindingAdoptProfile(...request.args);
      return "saved";
    case "design": {
      const result = await commands.castingAdoptDesign(...request.args);
      return result.binding.Err === undefined ? "saved" : "savedWithoutBinding";
    }
  }
}

/** Keep the exact command across navigation until a receipt makes it safe to read only. */
export function useCastingAdoption(
  projectId: string,
  runId: string,
  target: BindingTarget,
  refresh: () => Promise<void>,
) {
  const [recovery, setRecovery] = useWorkspaceState<Recovery | null>(
    projectId,
    JSON.stringify(["casting-adoption", runId, target]),
    null,
  );
  const [pending, setPending] = useState(false);
  const [savedWithoutBinding, setSavedWithoutBinding] = useState(false);

  async function run(request?: Adoption): Promise<void> {
    if (pending) return;
    setPending(true);
    let failure = recovery;
    try {
      if (request) {
        failure = { kind: "unknown", request };
        setRecovery(failure);
        const outcome = await submit(request);
        setSavedWithoutBinding(outcome === "savedWithoutBinding");
        failure = { kind: "read" };
        setRecovery(failure);
      }
      await refresh();
      setRecovery(null);
    } catch (error) {
      if (
        failure?.kind === "unknown" &&
        bindingWriteFailure(error) === "rejected"
      ) {
        setRecovery({ kind: "rejected" });
      }
    } finally {
      setPending(false);
    }
  }

  const retry = recovery?.kind === "unknown" ? recovery.request : undefined;
  return {
    run,
    pending,
    savedWithoutBinding,
    recovery: pending ? null : recovery,
    retry: () => run(retry),
  };
}

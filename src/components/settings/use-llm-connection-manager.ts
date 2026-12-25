import { useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import {
  publishLlmSnapshot,
  refreshLlmConnections,
  useLlmConnections,
} from "@/hooks/use-llm-connections";
import type { LlmConnection, LlmModel, ProbeKind } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { llmErrorKey, llmErrors } from "@/lib/llm";
import type { ProbeRun } from "./llm-connection-browser";
import type { ConnectionDialogMode } from "./llm-connection-dialog";
import { probeKinds } from "./llm-model-probe-row";

export function useLlmConnectionManager(options?: {
  onDeleted?: () => void;
}) {
  const { t, i18n } = useLingui();
  const { snapshot } = useLlmConnections();
  const [readingConnections, setReadingConnections] = useState(isTauri);
  const [connectionReadError, setConnectionReadError] = useState<
    keyof typeof llmErrors | null
  >(null);
  const [connectionDialog, setConnectionDialog] =
    useState<ConnectionDialogMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probeRun, setProbeRun] = useState<ProbeRun | null>(null);
  const activeProbe = useRef<{ id: string; stopping: boolean } | null>(null);
  const mounted = useRef(true);
  const onDeletedRef = useRef(options?.onDeleted);
  onDeletedRef.current = options?.onDeleted;

  const readConnections = useCallback(async () => {
    if (!isTauri()) return;
    setReadingConnections(true);
    setConnectionReadError(null);
    try {
      await refreshLlmConnections();
    } catch (cause) {
      if (mounted.current) setConnectionReadError(llmErrorKey(cause));
    } finally {
      if (mounted.current) setReadingConnections(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (isTauri()) void readConnections();
    return () => {
      mounted.current = false;
    };
  }, [readConnections]);

  async function run(action: () => Promise<void>): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      await action();
      return null;
    } catch (cause) {
      const failure = i18n._(llmErrors[llmErrorKey(cause)]);
      if (mounted.current) setError(failure);
      return failure;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function deleteConnection(connection: LlmConnection) {
    return run(async () => {
      const next = await commands.llmDeleteConnection(
        connection.id,
        connection.revision,
      );
      if (mounted.current) {
        publishLlmSnapshot(next);
        toast.add({
          type: "success",
          title: t`已删除连接「${connection.name}」`,
        });
        setConnectionDialog((current) =>
          current?.kind === "edit" && current.connectionId === connection.id
            ? null
            : current,
        );
        onDeletedRef.current?.();
      }
    });
  }

  function setDefaultModel(selected: Parameters<typeof commands.llmSetDefault>[0]) {
    return run(async () => {
      const next = await commands.llmSetDefault(selected);
      if (mounted.current) publishLlmSnapshot(next);
    });
  }

  async function runTests(connection: LlmConnection, model: LlmModel) {
    if (busy || activeProbe.current) return;
    const operation = { id: crypto.randomUUID(), stopping: false };
    activeProbe.current = operation;
    const progress: ProbeRun = {
      connectionId: connection.id,
      modelId: model.id,
      revision: connection.revision,
      step: "connection",
      received: [],
      outcome: "running",
    };
    const updateProgress = (
      outcome: ProbeRun["outcome"],
      step: ProbeKind,
      received: readonly ProbeKind[],
    ) => {
      if (mounted.current) setProbeRun({ ...progress, outcome, step, received });
    };

    await run(async () => {
      let currentStep: ProbeKind = "connection";
      const received: ProbeKind[] = [];
      try {
        for (const kind of probeKinds) {
          if (!mounted.current) return;
          if (operation.stopping) break;
          currentStep = kind;
          updateProgress("running", currentStep, [...received]);
          const next = await commands.llmProbe(
            { connectionId: connection.id, modelId: model.id },
            kind,
            operation.id,
          );
          if (!mounted.current) return;
          publishLlmSnapshot(next);
          const updated = next.connections.find(
            (entry) => entry.id === connection.id,
          );
          const result = updated?.probes.find(
            (probe) =>
              probe.modelId === model.id &&
              probe.kind === kind &&
              probe.revision === connection.revision,
          );
          if (!result || updated?.revision !== connection.revision) {
            if (operation.stopping) break;
            throw "conflict";
          }
          received.push(kind);
          if (operation.stopping || result.failure === "cancelled") {
            updateProgress("stopped", currentStep, received);
            return;
          }
          if (result.failure) {
            updateProgress("failed", currentStep, received);
            return;
          }
        }
        updateProgress(
          operation.stopping ? "stopped" : "passed",
          currentStep,
          received,
        );
      } catch (cause) {
        updateProgress(
          operation.stopping ? "stopped" : "failed",
          currentStep,
          received,
        );
        if (!operation.stopping) throw cause;
      }
    });
    activeProbe.current = null;
  }

  function stopTests() {
    const operation = activeProbe.current;
    if (!operation || operation.stopping) return;
    operation.stopping = true;
    setProbeRun((current) => current && { ...current, outcome: "stopping" });
    void commands.llmCancelProbe(operation.id).catch((cause) => {
      if (mounted.current && activeProbe.current === operation) {
        setError(i18n._(llmErrors[llmErrorKey(cause)]));
      }
    });
  }

  return {
    snapshot,
    setSnapshot: publishLlmSnapshot,
    readingConnections,
    readError: connectionReadError
      ? i18n._(llmErrors[connectionReadError])
      : null,
    connectionDialog,
    setConnectionDialog,
    busy,
    error,
    setError,
    probeRun,
    readConnections,
    run,
    deleteConnection,
    setDefaultModel,
    runTests,
    stopTests,
  };
}

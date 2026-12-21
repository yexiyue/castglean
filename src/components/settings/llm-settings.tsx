import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AppState } from "@/components/app-state";
import { PlusIcon } from "@/components/icons";
import {
  ListRefreshError,
  ListRefreshing,
  ListResults,
} from "@/components/resource-list";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import {
  publishLlmSnapshot,
  refreshLlmConnections,
  useLlmConnections,
} from "@/hooks/use-llm-connections";
import type { LlmConnection, LlmModel, ProbeKind } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { llmErrorKey, llmErrors } from "@/lib/llm";
import {
  LlmConnectionDetail,
  LlmConnectionList,
  LlmConnectionSkeletons,
  type ProbeRun,
} from "./llm-connection-browser";
import {
  type ConnectionDialogMode,
  LlmConnectionDialog,
} from "./llm-connection-dialog";
import { LlmModelParamsDialog } from "./llm-model-params-dialog";
import { LlmProbeAnnouncement, probeKinds } from "./llm-model-probe-row";
import { SettingsPageHeader } from "./settings-page-header";

export { ReasoningSelect } from "./llm-schema";

type ConnectionView =
  | { kind: "list" }
  | { kind: "detail"; id: string; modelId?: string };

export function LlmSettings({
  active,
  sectionTitle,
}: {
  active: boolean;
  sectionTitle: string;
}) {
  const { t, i18n } = useLingui();
  const formId = useId();
  const connectionSection = useRef<HTMLElement>(null);
  const { snapshot } = useLlmConnections();
  const [readingConnections, setReadingConnections] = useState(isTauri);
  const [connectionReadError, setConnectionReadError] = useState<
    keyof typeof llmErrors | null
  >(null);
  const initialRead = isTauri() && readingConnections && snapshot === null;
  const connectionLoadingLabel = t({
    comment: "读取已保存的 LLM 连接列表",
    message: "正在读取服务连接…",
  });
  const readError = connectionReadError
    ? i18n._(llmErrors[connectionReadError])
    : null;
  const setSnapshot = publishLlmSnapshot;

  const [view, setView] = useState<ConnectionView>({ kind: "list" });
  const [connectionDialog, setConnectionDialog] =
    useState<ConnectionDialogMode | null>(null);
  const [modelParamsTarget, setModelParamsTarget] = useState<{
    connection: LlmConnection;
    model: LlmModel;
  } | null>(null);
  const [pendingFocus, requestFocus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probeRun, setProbeRun] = useState<ProbeRun | null>(null);
  const activeProbe = useRef<{ id: string; stopping: boolean } | null>(null);
  const mounted = useRef(true);

  const detail =
    view.kind === "detail"
      ? snapshot?.connections.find((connection) => connection.id === view.id)
      : null;

  const readConnections = useCallback(async () => {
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

  const retryConnections = (
    <Button variant="outline" onClick={() => void readConnections()}>
      <Trans comment="重新读取 LLM 配置">重新读取</Trans>
    </Button>
  );

  useEffect(() => {
    mounted.current = true;
    if (isTauri()) void readConnections();
    return () => {
      mounted.current = false;
    };
  }, [readConnections]);

  useLayoutEffect(() => {
    if (busy || !pendingFocus) return;
    document.getElementById(`${formId}-${pendingFocus}`)?.focus();
    requestFocus(null);
  }, [busy, pendingFocus, formId]);

  function show(next: ConnectionView, focus: string | null) {
    if (view.kind !== next.kind) {
      const content = connectionSection.current?.closest(
        '[data-slot="settings-content"]',
      );
      if (content) content.scrollTop = 0;
    }
    setError(null);
    setView(next);
    requestFocus(focus);
  }

  function showList(connectionId?: string) {
    show({ kind: "list" }, connectionId ? `connection-${connectionId}` : "add");
  }

  function showDetail(id: string, modelId?: string, focusFallback = "detail") {
    show(
      { kind: "detail", id, modelId },
      modelId ? `model-${modelId}` : focusFallback,
    );
  }

  // 返回失败原因供确认弹窗就地展示，成功返回 null。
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

  async function deleteConnection(
    connection: LlmConnection,
    returnToList: boolean,
  ) {
    return run(async () => {
      const next = await commands.llmDeleteConnection(
        connection.id,
        connection.revision,
      );
      if (mounted.current) {
        setSnapshot(next);
        toast.add({
          type: "success",
          title: t`已删除连接「${connection.name}」`,
        });
        if (returnToList) showList();
      }
    });
  }

  async function removeModelFromConnection(
    connection: LlmConnection,
    model: LlmModel,
  ) {
    await run(async () => {
      const next = await commands.llmUpdateConnection(
        {
          id: connection.id,
          expectedRevision: connection.revision,
          name: connection.name,
          protocol: connection.protocol,
          endpoint: connection.endpoint,
          models: connection.models.filter((entry) => entry.id !== model.id),
          credential: { kind: "keep" },
        },
        crypto.randomUUID(),
      );
      if (mounted.current) setSnapshot(next);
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
      if (mounted.current)
        setProbeRun({ ...progress, outcome, step, received });
    };

    await run(async () => {
      let step: ProbeKind = "connection";
      const received: ProbeKind[] = [];
      try {
        for (const kind of probeKinds) {
          if (!mounted.current) return;
          if (operation.stopping) break;
          step = kind;
          updateProgress("running", step, [...received]);
          const next = await commands.llmProbe(
            { connectionId: connection.id, modelId: model.id },
            kind,
            operation.id,
          );
          if (!mounted.current) return;
          setSnapshot(next);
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
            updateProgress("stopped", step, received);
            return;
          }
          if (result.failure) {
            updateProgress("failed", step, received);
            return;
          }
        }
        updateProgress(
          operation.stopping ? "stopped" : "passed",
          step,
          received,
        );
      } catch (cause) {
        updateProgress(
          operation.stopping ? "stopped" : "failed",
          step,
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

  if (!isTauri())
    return (
      <>
        <SettingsPageHeader title={sectionTitle} />
        <Alert className="mt-4">
          <AlertDescription>
            <Trans>浏览器预览：请在桌面应用中配置和测试 LLM 连接。</Trans>
          </AlertDescription>
        </Alert>
      </>
    );

  const returnToList = t({
    comment: "从连接详情返回已保存的连接列表",
    message: "返回连接列表",
  });
  const title =
    view.kind === "detail" ? (detail?.name ?? sectionTitle) : sectionTitle;
  const back: ComponentProps<typeof SettingsPageHeader>["back"] =
    view.kind === "detail"
      ? {
          label: returnToList,
          disabled: busy,
          onClick: () => showList(detail?.id),
        }
      : undefined;

  return (
    <section
      ref={connectionSection}
      className="flex min-w-0 flex-1 flex-col gap-4"
      aria-label={t({
        comment: "LLM 连接设置分区名称",
        message: "文本模型连接",
      })}
    >
      <SettingsPageHeader
        title={title}
        titleId={view.kind === "detail" ? `${formId}-detail` : undefined}
        back={back}
        action={
          view.kind === "list" && isTauri() ? (
            <div className="flex items-center gap-2">
              {readingConnections && snapshot && (
                <ListRefreshing label={connectionLoadingLabel} />
              )}
              <Button
                id={`${formId}-add`}
                disabled={busy || !snapshot}
                onClick={() => setConnectionDialog({ kind: "add" })}
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                <Trans comment="添加 LLM 服务配置">添加连接</Trans>
              </Button>
            </div>
          ) : null
        }
      />
      <LlmProbeAnnouncement
        progress={
          detail?.id === probeRun?.connectionId &&
          detail?.revision === probeRun?.revision
            ? probeRun
            : null
        }
      />
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {snapshot?.cleanupRequired ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-sm">
          <span>
            <Trans>部分旧密钥尚未清理，请解锁系统凭据库后重试。</Trans>
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const next = await commands.llmCleanupCredentials();
                setSnapshot(next);
                if (!next.cleanupRequired)
                  toast.add({ type: "success", title: t`已清理旧密钥` });
              })
            }
          >
            <Trans comment="重试删除不再使用的系统密钥">清理旧密钥</Trans>
          </Button>
        </div>
      ) : null}

      {view.kind === "list" ? (
        <>
          {readError && snapshot && (
            <ListRefreshError message={readError} action={retryConnections} />
          )}
          <ListResults
            scroll={false}
            loadingLabel={initialRead ? connectionLoadingLabel : undefined}
          >
            {initialRead ? (
              <LlmConnectionSkeletons />
            ) : snapshot ? (
              <LlmConnectionList
                idPrefix={formId}
                snapshot={snapshot}
                busy={busy}
                onDetail={showDetail}
                onEdit={(connection) =>
                  setConnectionDialog({ kind: "edit", connection })
                }
                onDelete={(connection) => deleteConnection(connection, false)}
              />
            ) : (
              <AppState
                kind="error"
                title={readError}
                actions={retryConnections}
              />
            )}
          </ListResults>
        </>
      ) : (
        <LlmConnectionDetail
          key={detail?.id ?? view.id}
          idPrefix={formId}
          detail={detail}
          initialModelId={view.modelId}
          defaultModel={snapshot?.defaultModel}
          probeRun={probeRun}
          busy={busy}
          onEdit={(connection) =>
            setConnectionDialog({ kind: "edit", connection })
          }
          onAddModel={(connection) =>
            setConnectionDialog({
              kind: "edit",
              connection,
              focusModels: true,
            })
          }
          onEditModel={(connection, model) =>
            setModelParamsTarget({ connection, model })
          }
          onRemoveModel={(connection, model) =>
            void removeModelFromConnection(connection, model)
          }
          onDelete={(connection) => deleteConnection(connection, true)}
          onDefault={(selected) =>
            void run(async () => {
              const next = await commands.llmSetDefault(selected);
              if (mounted.current) setSnapshot(next);
            })
          }
          onCancel={stopTests}
          onTest={(connection, model) => void runTests(connection, model)}
        />
      )}

      <LlmConnectionDialog
        mode={connectionDialog}
        active={active}
        snapshot={snapshot}
        reasoningCatalog={snapshot?.reasoningCatalog ?? []}
        onClose={() => setConnectionDialog(null)}
        onSnapshot={setSnapshot}
        onSaved={(saved) => {
          setConnectionDialog(null);
          if (saved) showDetail(saved.id);
          else showList();
        }}
      />

      <LlmModelParamsDialog
        active={active}
        target={modelParamsTarget}
        catalog={snapshot?.reasoningCatalog ?? []}
        onClose={() => setModelParamsTarget(null)}
        onSaved={setSnapshot}
      />
    </section>
  );
}

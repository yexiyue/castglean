import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useId, useLayoutEffect, useRef, useState } from "react";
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
import { commands } from "@/lib/bindings";
import {
  LlmConnectionList,
  LlmConnectionSkeletons,
} from "./llm-connection-browser";
import { LlmConnectionDialog } from "./llm-connection-dialog";
import { SettingsPageHeader } from "./settings-page-header";
import { useLlmConnectionManager } from "./use-llm-connection-manager";

export { ReasoningSelect } from "./llm-schema";

export function LlmSettings({
  active,
  sectionTitle,
}: {
  active: boolean;
  sectionTitle: string;
}) {
  const { t } = useLingui();
  const formId = useId();
  const connectionSection = useRef<HTMLElement>(null);
  const [pendingFocus, requestFocus] = useState<string | null>(null);
  const {
    snapshot,
    setSnapshot,
    readingConnections,
    readError,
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
  } = useLlmConnectionManager({
    onDeleted: () => requestFocus("add"),
  });
  const initialRead = isTauri() && readingConnections && snapshot === null;
  const connectionLoadingLabel = t({
    comment: "读取已保存的 LLM 连接列表",
    message: "正在读取服务连接…",
  });

  const retryConnections = (
    <Button variant="outline" onClick={() => void readConnections()}>
      <Trans comment="重新读取 LLM 配置">重新读取</Trans>
    </Button>
  );

  useLayoutEffect(() => {
    if (busy || !pendingFocus) return;
    document.getElementById(`${formId}-${pendingFocus}`)?.focus();
    requestFocus(null);
  }, [busy, pendingFocus, formId]);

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
        title={sectionTitle}
        action={
          isTauri() ? (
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
            onOpen={(connectionId, modelId) => {
              setError(null);
              setConnectionDialog({ kind: "edit", connectionId, modelId });
            }}
            onEdit={(connection) => {
              setError(null);
              setConnectionDialog({
                kind: "edit",
                connectionId: connection.id,
                expandAdvanced: true,
              });
            }}
            onDelete={(connection) => deleteConnection(connection)}
          />
        ) : (
          <AppState kind="error" title={readError} actions={retryConnections} />
        )}
      </ListResults>

      <LlmConnectionDialog
        mode={connectionDialog}
        active={active}
        snapshot={snapshot}
        reasoningCatalog={snapshot?.reasoningCatalog ?? []}
        defaultModel={snapshot?.defaultModel}
        probeRun={probeRun}
        externalBusy={busy}
        onClose={() => {
          const returnId =
            connectionDialog?.kind === "edit"
              ? connectionDialog.connectionId
              : null;
          setConnectionDialog(null);
          requestFocus(returnId ? `connection-${returnId}` : "add");
        }}
        onSnapshot={setSnapshot}
        onSaved={(saved) => {
          setConnectionDialog(null);
          requestFocus(saved ? `connection-${saved.id}` : "add");
        }}
        onDefault={(selected) => void setDefaultModel(selected)}
        onTest={(connection, model) => void runTests(connection, model)}
        onCancelTest={stopTests}
        onDelete={(connection) => deleteConnection(connection)}
      />
    </section>
  );
}

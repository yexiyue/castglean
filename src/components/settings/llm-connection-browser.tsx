import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { ChevronRightIcon, IntegrationPlugIcon } from "@/components/icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  LlmConnection,
  LlmModel,
  LlmProtocol,
  LlmSnapshot,
  ModelSelection,
} from "@/lib/bindings";
import { matchesLlmModel } from "./llm-model-label";
import { LlmModelProbeRow, type ProbeProgress } from "./llm-model-probe-row";
import { llmProviderPresets, matchesPreset } from "./llm-provider-presets";

export type ProbeRun = ProbeProgress & {
  connectionId: string;
  modelId: string;
  revision: number;
};

const protocolLabels: Record<LlmProtocol, string> = {
  openai: "OpenAI Compatible",
  anthropic: "Anthropic",
  gemini: "Gemini",
};
const connectionGrid =
  "grid list-disc grid-cols-[repeat(auto-fit,minmax(min(100%,23rem),1fr))] gap-3 marker:text-transparent";

export function LlmConnectionSkeletons() {
  return (
    <ul className={connectionGrid}>
      {[1, 2, 3].map((card) => (
        <li
          key={card}
          className="flex min-h-22 min-w-0 items-center gap-3 rounded-xl bg-muted/60 p-4"
        >
          <Skeleton className="size-10 shrink-0 bg-background/70" />
          <div className="grid min-w-0 flex-1 gap-1">
            <Skeleton className="h-5 w-28 max-w-full bg-background/70" />
            <Skeleton className="h-3 w-16 bg-background/70" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function LlmConnectionList({
  idPrefix,
  snapshot,
  onDetail,
}: {
  idPrefix: string;
  snapshot: LlmSnapshot;
  onDetail: (id: string) => void;
}) {
  const { connections, defaultModel: selection } = snapshot;
  if (!connections.length) {
    return (
      <AppState
        kind="empty"
        title={<Trans>尚未添加连接</Trans>}
        description={
          <Trans>添加文本模型连接后，工程助手可使用模型进行章节分析。</Trans>
        }
      />
    );
  }

  return (
    <ul className={connectionGrid}>
      {connections.map((connection) => {
        const defaultModel =
          selection?.connectionId === connection.id
            ? connection.models.find((model) => model.id === selection.modelId)
            : null;
        const count = connection.models.length;
        const summary =
          defaultModel?.name ?? protocolLabels[connection.protocol];
        const Logo = llmProviderPresets.find((preset) =>
          matchesPreset(preset, connection.protocol, connection.endpoint),
        )?.Logo;
        return (
          <li key={connection.id} className="min-w-0">
            <Button
              id={`${idPrefix}-connection-${connection.id}`}
              variant="ghost"
              size={null}
              className="size-full min-h-22 gap-3 rounded-xl bg-muted/60 p-4 text-left"
              onClick={() => onDetail(connection.id)}
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                {Logo ? (
                  <Logo size={20} className="size-5" aria-hidden />
                ) : (
                  <IntegrationPlugIcon className="size-5" aria-hidden />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span
                  className="line-clamp-2 text-base/5 font-semibold wrap-anywhere whitespace-normal"
                  title={connection.name}
                >
                  {connection.name}
                </span>
                <span className="flex items-start gap-1.5 text-xs/5 font-normal text-muted-foreground">
                  {defaultModel ? (
                    <Badge variant="secondary">
                      <Trans comment="当前全局默认模型标记">默认</Trans>
                    </Badge>
                  ) : null}
                  <span className="min-w-0 wrap-anywhere whitespace-normal">
                    {summary}
                  </span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs font-normal text-muted-foreground">
                <Plural value={count} one="# 个模型" other="# 个模型" />
                <ChevronRightIcon aria-hidden />
              </span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export function LlmConnectionDetail({
  idPrefix,
  detail,
  initialModelId,
  defaultModel,
  probeRun,
  busy,
  onEdit,
  onEditModel,
  onDelete,
  onDefault,
  onCancel,
  onTest,
}: {
  idPrefix: string;
  detail?: LlmConnection | null;
  initialModelId?: string;
  defaultModel?: ModelSelection | null;
  probeRun: ProbeRun | null;
  busy: boolean;
  onEdit: (connection: LlmConnection) => void;
  onEditModel: (connection: LlmConnection, model: LlmModel) => void;
  // 返回删除失败的原因，成功返回 null。
  onDelete: (connection: LlmConnection) => Promise<string | null>;
  onDefault: (selected: ModelSelection) => void;
  onCancel: () => void;
  onTest: (connection: LlmConnection, model: LlmModel) => void;
}) {
  const { t } = useLingui();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [openModel, setOpenModel] = useState(initialModelId ?? null);
  const [query, setQuery] = useState("");
  const matchingModels =
    detail?.models.filter((model) => matchesLlmModel(model, query)) ?? [];
  // 失败原因留在弹窗内供重试；成功时父级切回连接列表，本组件随详情卸载。
  async function removeConnection() {
    if (!detail) return;
    const failure = await onDelete(detail);
    if (failure) setDeleteError(failure);
    else setConfirmDelete(false);
  }
  return (
    <div className="space-y-4">
      {detail ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-xs/5 wrap-anywhere text-muted-foreground">
              {protocolLabels[detail.protocol]} · {detail.endpoint}
            </p>
            <div className="flex items-center gap-1">
              <Button
                id={`${idPrefix}-edit`}
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => onEdit(detail)}
              >
                <Trans comment="编辑当前已保存的 LLM 连接">编辑连接</Trans>
              </Button>
              <AlertDialog
                open={confirmDelete}
                onOpenChange={(open) => {
                  // 删除进行中忽略关闭请求，结果未知时不让弹窗消失。
                  if (busy) return;
                  if (open) setDeleteError(null);
                  setConfirmDelete(open);
                }}
              >
                <AlertDialogTrigger
                  render={<Button variant="ghost" size="sm" disabled={busy} />}
                >
                  <Trans comment="删除 LLM 连接">删除</Trans>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle className="wrap-anywhere">
                      <Trans comment="连接名称出现在删除确认标题中">
                        删除连接「{detail.name}」？
                      </Trans>
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      <Trans>
                        将删除此连接及其密钥，此连接下的模型配置和能力测试记录也会删除。
                      </Trans>
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  {deleteError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {deleteError}
                    </p>
                  ) : null}
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>
                      <Trans comment="放弃删除并关闭确认">取消</Trans>
                    </AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      disabled={busy}
                      onClick={() => void removeConnection()}
                    >
                      <Trans comment="确认删除 LLM 连接">删除连接</Trans>
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">
                <Trans context="LLM service model list">模型</Trans>
              </h3>
              {detail.models.length > 1 || query ? (
                <SearchInput
                  value={query}
                  disabled={busy}
                  className="max-w-xs flex-1 basis-48"
                  aria-label={t({
                    message: "搜索模型",
                    comment: "按显示名称或模型 ID 筛选文本模型",
                  })}
                  placeholder={t({
                    message: "搜索模型名称或 ID…",
                    comment: "模型列表搜索框提示",
                  })}
                  onValueChange={setQuery}
                />
              ) : null}
            </div>
            {matchingModels.length ? (
              <ul className="list-disc divide-y divide-border/60 marker:text-transparent">
                {matchingModels.map((model) => (
                  <li key={model.id}>
                    <LlmModelProbeRow
                      id={`${idPrefix}-model-${model.id}`}
                      connection={detail}
                      model={model}
                      open={openModel === model.id}
                      onOpenChange={(open) =>
                        setOpenModel(open ? model.id : null)
                      }
                      onEdit={() => onEditModel(detail, model)}
                      isDefault={
                        defaultModel?.connectionId === detail.id &&
                        defaultModel.modelId === model.id
                      }
                      progress={
                        probeRun?.connectionId === detail.id &&
                        probeRun.modelId === model.id &&
                        probeRun.revision === detail.revision
                          ? probeRun
                          : null
                      }
                      busy={busy}
                      onDefault={() =>
                        onDefault({
                          connectionId: detail.id,
                          modelId: model.id,
                        })
                      }
                      onCancel={onCancel}
                      onTest={() => onTest(detail, model)}
                    />
                  </li>
                ))}
              </ul>
            ) : detail.models.length ? (
              <AppState
                kind="search"
                compact
                className="min-h-32"
                title={<Trans>当前筛选下没有匹配的模型。</Trans>}
                actions={
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setQuery("")}
                  >
                    <Trans>清除搜索</Trans>
                  </Button>
                }
              />
            ) : (
              <AppState
                compact
                className="min-h-32"
                title={
                  <Trans>尚未添加模型。编辑连接可获取或手动添加模型。</Trans>
                }
              />
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>此连接已不存在。</Trans>
        </p>
      )}
    </div>
  );
}

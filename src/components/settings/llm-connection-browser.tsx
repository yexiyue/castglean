import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import {
  EllipsisIcon,
  IntegrationPlugIcon,
  PencilIcon,
  TrashIcon,
} from "@/components/icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, PlainButton } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import type { LlmConnection, LlmSnapshot } from "@/lib/bindings";
import type { ProbeProgress } from "./llm-model-probe-row";
import { llmProviderPresets, matchesPreset } from "./llm-provider-presets";
import { protocolLabels } from "./llm-schema";

export type ProbeRun = ProbeProgress & {
  connectionId: string;
  modelId: string;
  revision: number;
};

function providerLogo(
  connection: Pick<LlmConnection, "protocol" | "endpoint">,
) {
  return llmProviderPresets.find((preset) =>
    matchesPreset(preset, connection.protocol, connection.endpoint),
  )?.Logo;
}

export function LlmConnectionSkeletons() {
  return (
    <ul className="list-disc divide-y divide-border/70 rounded-lg border border-border bg-background marker:text-transparent">
      {[1, 2, 3].map((card) => (
        <li
          key={card}
          className="flex min-h-16 min-w-0 items-center gap-3 px-4 py-3"
        >
          <Skeleton className="size-9 shrink-0 rounded-lg" />
          <div className="grid min-w-0 flex-1 gap-1.5">
            <Skeleton className="h-4 w-32 max-w-full" />
            <Skeleton className="h-3 w-52 max-w-full" />
          </div>
          <Skeleton className="h-4 w-14 shrink-0" />
        </li>
      ))}
    </ul>
  );
}

export function LlmConnectionList({
  idPrefix,
  snapshot,
  busy = false,
  onOpen,
  onEdit,
  onDelete,
}: {
  idPrefix: string;
  snapshot: LlmSnapshot;
  busy?: boolean;
  onOpen: (id: string, modelId?: string) => void;
  onEdit?: (connection: LlmConnection) => void;
  onDelete?: (connection: LlmConnection) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const { connections, defaultModel: selection } = snapshot;
  const [deleteTarget, setDeleteTarget] = useState<LlmConnection | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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

  const defaultConnection = selection
    ? (connections.find((c) => c.id === selection.connectionId) ?? null)
    : null;
  const defaultModelEntry =
    defaultConnection && selection
      ? (defaultConnection.models.find((m) => m.id === selection.modelId) ??
        null)
      : null;
  const DefaultLogo = defaultConnection
    ? providerLogo(defaultConnection)
    : null;

  async function confirmDeleteConnection() {
    if (!deleteTarget || !onDelete) return;
    const failure = await onDelete(deleteTarget);
    if (failure) setDeleteError(failure);
    else setDeleteTarget(null);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="shrink-0 text-xs font-medium text-muted-foreground">
            <Trans comment="全局默认文本模型摘要栏标题">默认模型</Trans>
          </span>
          {defaultConnection && defaultModelEntry ? (
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="grid size-6 shrink-0 place-items-center rounded-md border border-border/60 bg-background text-muted-foreground">
                {DefaultLogo ? (
                  <DefaultLogo size={14} className="size-3.5" aria-hidden />
                ) : (
                  <IntegrationPlugIcon className="size-3.5" aria-hidden />
                )}
              </span>
              <span className="truncate font-medium">
                {defaultModelEntry.name}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                · {defaultConnection.name}
              </span>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              <Trans>
                可在连接设置中设置默认模型。未设置时，助手里首次选择的模型将成为默认模型。
              </Trans>
            </span>
          )}
        </div>
        {defaultConnection && defaultModelEntry ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onOpen(defaultConnection.id, defaultModelEntry.id)}
          >
            <Trans comment="从默认模型摘要栏跳转到对应连接详情">查看连接</Trans>
          </Button>
        ) : null}
      </div>

      <ul className="list-disc divide-y divide-border/70 rounded-lg border border-border bg-background marker:text-transparent">
        {connections.map((connection) => {
          const defaultModel =
            selection?.connectionId === connection.id
              ? connection.models.find(
                  (model) => model.id === selection.modelId,
                )
              : null;
          const count = connection.models.length;
          const Logo = providerLogo(connection);
          return (
            <li
              key={connection.id}
              className="flex min-w-0 items-center gap-1 transition-colors hover:bg-muted/30"
            >
              <PlainButton
                id={`${idPrefix}-connection-${connection.id}`}
                type="button"
                className="flex min-h-16 min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => onOpen(connection.id)}
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground">
                  {Logo ? (
                    <Logo size={18} className="size-4.5" aria-hidden />
                  ) : (
                    <IntegrationPlugIcon className="size-4.5" aria-hidden />
                  )}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="truncate text-sm/5 font-medium"
                      title={connection.name}
                    >
                      {connection.name}
                    </span>
                    {defaultModel ? (
                      <Badge variant="secondary">
                        <Trans comment="当前全局默认模型标记">默认</Trans>
                      </Badge>
                    ) : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs/5 text-muted-foreground">
                    <span>{protocolLabels[connection.protocol]}</span>
                    <span aria-hidden>·</span>
                    <span className="truncate">{connection.endpoint}</span>
                    <span aria-hidden>·</span>
                    <span>
                      {connection.hasKey ? (
                        <Trans comment="连接已配置 API 密钥">已配置密钥</Trans>
                      ) : (
                        <Trans comment="连接未配置 API 密钥">无密钥</Trans>
                      )}
                    </span>
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  <Plural value={count} one="# 个模型" other="# 个模型" />
                </span>
              </PlainButton>
              {onEdit || onDelete ? (
                <div className="shrink-0 pr-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={busy}
                          aria-label={t({
                            message: `连接 ${connection.name} 的更多操作`,
                            comment: "连接列表项右侧更多菜单按钮的无障碍标签",
                          })}
                        />
                      }
                    >
                      <EllipsisIcon aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {onEdit ? (
                        <DropdownMenuItem onClick={() => onEdit(connection)}>
                          <PencilIcon aria-hidden />
                          <Trans comment="编辑当前已保存的 LLM 连接">
                            编辑连接
                          </Trans>
                        </DropdownMenuItem>
                      ) : null}
                      {onEdit && onDelete ? <DropdownMenuSeparator /> : null}
                      {onDelete ? (
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => {
                            setDeleteError(null);
                            setDeleteTarget(connection);
                          }}
                        >
                          <TrashIcon aria-hidden />
                          <Trans comment="确认删除 LLM 连接">删除连接</Trans>
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (busy) return;
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              <Trans comment="连接名称出现在删除确认标题中">
                删除连接「{deleteTarget?.name ?? ""}」？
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
              onClick={() => void confirmDeleteConnection()}
            >
              <Trans comment="确认删除 LLM 连接">删除连接</Trans>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { DownloadIcon, PauseIcon, SquareIcon } from "@/components/icons";
import { ModelPreparationDialog } from "@/components/models/model-preparation-dialog";
import {
  ModelFailureNotice,
  ResourceProgressPanel,
} from "@/components/models/model-resource-feedback";
import { usePreparationControls } from "@/components/models/prepare-actions";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import { Button } from "@/components/ui/button";
import {
  failureKind,
  formatBytes,
  type ModelEntry,
  missingBytes,
  modelId,
  variantOf,
} from "@/lib/models";
import { cn } from "@/lib/utils";

/**
 * 渐进式原位模型准备提示：用于在具体功能触点（情绪分析、语音转写、声线分析等）
 * 引导用户按需下载进阶模型，无需离开当前上下文。模型就绪后自动隐藏。
 */
export function InlineModelPrompt({
  entry,
  description,
  label,
  onReady,
  className,
}: {
  entry: ModelEntry | null | undefined;
  description?: ReactNode;
  label?: string;
  onReady?: () => void;
  className?: string;
}) {
  const [preparing, setPreparing] = useState<string | null>(null);
  const { busy, actionIssue, setActionIssue, stopPrepare } =
    usePreparationControls();

  if (!entry) return null;
  const state = variantOf(entry.resource);
  if (state === "Ready") return null;

  const isActive = state === "Downloading" || state === "Preparing";
  const isPaused = state === "Paused";
  const progress = isActive || isPaused;
  const failure = failureKind(entry.resource);
  const bytes = missingBytes(entry.resource);
  const id = modelId(entry);
  const isBusy = busy === id;
  const interrupted =
    typeof entry.resource !== "string" && !!entry.resource.Interrupted;
  const cancelling =
    typeof entry.resource !== "string" &&
    entry.resource.Preparing?.phase === "Cancelling";

  return (
    <div
      data-slot="inline-model-prompt"
      className={cn(
        "min-w-0 space-y-2 text-xs",
        description &&
          "rounded-md border border-border/60 bg-muted/30 px-3 py-2.5",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {description && !progress ? (
          <p className="min-w-0 flex-1 basis-36 leading-5 text-muted-foreground">
            {description}
          </p>
        ) : (
          <div className="flex min-w-0 flex-1 basis-36 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
            {label && <span>{label}</span>}
            <span className="wrap-anywhere">{entry.name}</span>
            {!progress && !failure && (
              <ResourceStateBadge resource={entry.resource} />
            )}
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {isActive ? (
            <>
              {state === "Downloading" && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isBusy}
                  onClick={() => void stopPrepare(entry, "pause")}
                >
                  <PauseIcon data-icon="inline-start" />
                  <Trans>暂停</Trans>
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={isBusy || cancelling}
                onClick={() => void stopPrepare(entry, "cancel")}
              >
                <SquareIcon data-icon="inline-start" />
                <Trans>取消</Trans>
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isBusy}
                onClick={() => {
                  setActionIssue(null);
                  setPreparing(id);
                }}
              >
                <DownloadIcon data-icon="inline-start" />
                {interrupted ? (
                  <Trans>继续准备</Trans>
                ) : isPaused ? (
                  <Trans>继续下载</Trans>
                ) : state === "Failed" ? (
                  <Trans>重试</Trans>
                ) : state === "Partial" ? (
                  <Trans>补齐下载</Trans>
                ) : bytes != null && bytes > 0 ? (
                  <Trans>下载 ({formatBytes(bytes)})</Trans>
                ) : (
                  <Trans>下载</Trans>
                )}
              </Button>
              {isPaused ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => void stopPrepare(entry, "cancel")}
                >
                  <Trans>取消</Trans>
                </Button>
              ) : (
                <Link
                  to="/models"
                  search={{ model: id }}
                  className="px-1 text-xs text-muted-foreground underline underline-offset-3 hover:text-foreground"
                >
                  <Trans>模型中心</Trans>
                </Link>
              )}
            </>
          )}
        </div>
      </div>

      {progress && <ResourceProgressPanel resource={entry.resource} inline />}

      {actionIssue?.modelId === id && (
        <p role="alert" className="text-xs text-destructive">
          {actionIssue.message}
        </p>
      )}

      {failure && <ModelFailureNotice failure={failure} />}

      {preparing === id && (
        <ModelPreparationDialog
          model={entry}
          onClose={() => setPreparing(null)}
          onStarted={(outcome) => {
            setPreparing(null);
            if (outcome === "AlreadyReady") onReady?.();
          }}
        />
      )}
    </div>
  );
}

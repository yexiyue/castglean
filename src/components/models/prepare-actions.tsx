import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactElement, useState } from "react";
import {
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
} from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { commands } from "@/lib/bindings";
import { type ModelEntry, modelId, variantOf } from "@/lib/models";

export function usePreparationControls() {
  const { t } = useLingui();
  const [busy, setBusy] = useState<string | null>(null);
  const [actionIssue, setActionIssue] = useState<{
    modelId: string;
    message: string;
  } | null>(null);
  async function stopPrepare(
    entry: ModelEntry,
    action: "pause" | "cancel",
  ): Promise<void> {
    const id = modelId(entry);
    setActionIssue(null);
    setBusy(id);
    try {
      if (action === "pause")
        await commands.pausePrepare(entry.backend, entry.model);
      else await commands.cancelPrepare(entry.backend, entry.model);
    } catch {
      const message =
        action === "pause"
          ? t({
              comment: "暂停下载命令失败时提示",
              message: "暂停下载失败，请重试。",
            })
          : t({
              comment: "取消下载命令失败时提示",
              message: "取消下载失败，请重试。",
            });
      setActionIssue({ modelId: id, message });
    } finally {
      setBusy((current) => (current === id ? null : current));
    }
  }

  return { busy, actionIssue, setActionIssue, stopPrepare };
}

export function PrepareActions({
  entry,
  busy,
  verifying,
  onPrepare,
  onPause,
  onResume,
  onCancel,
  onVerify,
}: {
  entry: ModelEntry;
  busy: boolean;
  verifying?: boolean;
  onPrepare: () => void;
  onPause: () => Promise<void>;
  onResume: () => void;
  onCancel: () => Promise<void>;
  onVerify?: () => void;
}): ReactElement | null {
  const variant = variantOf(entry.resource);
  if (variant === "Preparing") {
    const cancelling =
      typeof entry.resource !== "string" &&
      entry.resource.Preparing?.phase === "Cancelling";
    return (
      <Button
        variant="outline"
        disabled={busy || cancelling}
        onClick={() => void onCancel()}
      >
        <SquareIcon data-icon="inline-start" />
        <Trans comment="取消模型准备并等待后台转换退出">取消准备</Trans>
      </Button>
    );
  }
  if (variant === "Downloading") {
    return (
      <>
        <Button
          variant="ghost"
          className="text-muted-foreground hover:text-foreground sm:mr-auto"
          disabled={busy}
          onClick={() => void onCancel()}
        >
          <SquareIcon data-icon="inline-start" />
          <Trans comment="取消任务，已下载的缓存仍保留">取消下载</Trans>
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void onPause()}
        >
          <PauseIcon data-icon="inline-start" />
          <Trans comment="停止网络请求，保存断点和任务">暂停下载</Trans>
        </Button>
      </>
    );
  }
  if (variant === "Paused") {
    return (
      <>
        <Button
          variant="ghost"
          className="text-muted-foreground hover:text-foreground sm:mr-auto"
          disabled={busy}
          onClick={() => void onCancel()}
        >
          <Trans comment="移除暂停任务记录，保留共享缓存">取消下载</Trans>
        </Button>
        <Button disabled={busy} onClick={onResume}>
          <PlayIcon data-icon="inline-start" />
          {typeof entry.resource !== "string" && entry.resource.Interrupted ? (
            <Trans comment="重新确认中断的模型准备计划">继续准备</Trans>
          ) : (
            <Trans comment="从保存的下载断点恢复任务">继续下载</Trans>
          )}
        </Button>
      </>
    );
  }
  if (variant === "Ready") {
    if (!onVerify) return null;
    const hasPreset = entry.capabilities.preset;
    const hasClone = entry.capabilities.reference_cloning;
    const hasPrimaryAction = hasPreset || hasClone;
    return (
      <>
        <Button
          variant={hasPrimaryAction ? "ghost" : "outline"}
          className={
            hasPrimaryAction
              ? "text-muted-foreground hover:text-foreground sm:mr-auto"
              : undefined
          }
          disabled={verifying || entry.available_devices.length === 0}
          onClick={onVerify}
        >
          {verifying ? (
            <Trans comment="加载验证进行中">正在验证…</Trans>
          ) : (
            <Trans comment="加载一次模型以验证可用，随后释放">验证可用性</Trans>
          )}
        </Button>
        {hasClone && (
          <Link
            to="/voices/new"
            search={{ model: modelId(entry) }}
            className={buttonVariants({
              variant: hasPreset ? "outline" : "default",
            })}
          >
            <Trans comment="用该模型进入音色创建">创建音色</Trans>
          </Link>
        )}
        {hasPreset && (
          <Link
            to="/voices"
            search={{ model: modelId(entry), library: "preset" }}
            className={buttonVariants({ variant: "default" })}
          >
            <Trans comment="查看该模型随附的声音">浏览预置音色</Trans>
          </Link>
        )}
      </>
    );
  }
  const isRetry = variant === "Failed" || variant === "Partial";
  let label = <Trans comment="确认需求后准备模型资源">准备模型</Trans>;
  if (variant === "Partial") {
    label = <Trans comment="重新确认后补齐模型资源">继续准备</Trans>;
  } else if (variant === "Failed") {
    label = <Trans comment="重新确认失败的模型准备任务">重试准备</Trans>;
  }
  return (
    <>
      {entry.capabilities.reference_cloning && (
        <Link
          to="/voices/new"
          search={{ model: modelId(entry) }}
          className={buttonVariants({ variant: "outline" })}
        >
          <Trans comment="用该模型进入音色创建">创建音色</Trans>
        </Link>
      )}
      <Button
        disabled={
          busy ||
          (entry.purpose === "design" && !entry.available_devices.length)
        }
        onClick={onPrepare}
      >
        {isRetry ? (
          <RotateCcwIcon data-icon="inline-start" />
        ) : (
          <DownloadIcon data-icon="inline-start" />
        )}
        {label}
      </Button>
    </>
  );
}

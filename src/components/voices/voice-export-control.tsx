import { Trans, useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { CheckIcon, RotateCwIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  activeVoiceTask,
  type VoiceTransfers,
} from "@/hooks/use-voice-transfers";
import { commands } from "@/lib/bindings";
import { cn } from "@/lib/utils";
import { VoiceTransferFailure } from "./voice-transfer-feedback";

export function VoiceExportControl({
  transfers,
  scope,
  ids,
  label,
  variant = "default",
}: {
  transfers: VoiceTransfers;
  scope: string | null;
  ids: string[];
  label: string;
  variant?: "default" | "outline";
}) {
  const { t } = useLingui();
  const actionRef = useRef<HTMLButtonElement>(null);
  const attempt =
    transfers.exportAttempt?.scope === scope ? transfers.exportAttempt : null;
  const task = attempt ? transfers.exportTask : undefined;
  const [revealError, setRevealError] = useState<number | null>(null);
  const [revealing, setRevealing] = useState(false);
  const failure = attempt?.error ?? task?.error;
  const active =
    !!attempt && !attempt.error && (!task || activeVoiceTask(task));
  const failed = !!failure || task?.state === "Failed";
  const cancelled = task?.state === "Cancelled";
  const saved = task?.state === "Completed";
  const count =
    task?.stage === "Writing" &&
    task.total > 1 &&
    task.completed >= 0 &&
    task.completed < task.total
      ? { completed: task.completed, total: task.total }
      : null;
  const cancelling = task?.state === "Cancelling";
  let progressText = t`正在准备导出`;
  if (cancelling) {
    progressText = t`正在取消导出`;
  } else if (
    task?.stage === "Writing" &&
    (task.total === 0 || task.completed < task.total)
  ) {
    progressText = count
      ? t({
          message: `正在打包 ${count.completed}/${count.total}`,
          comment: "Number of voice assets written in this packaging stage.",
        })
      : t`正在打包`;
  } else if (task && task.stage !== "Checking" && task.stage !== "Planning") {
    progressText = t`正在保存音色包`;
  }
  const retry = failed || cancelled;
  const selectionChanged =
    attempt &&
    (attempt.ids.length !== ids.length ||
      ids.some((id) => !attempt.ids.includes(id)));
  const canExportSelection =
    ids.length > 0 && (saved || (retry && selectionChanged));
  const disabled =
    !transfers.desktop ||
    active ||
    revealing ||
    (!saved && (transfers.busy || (!retry && ids.length === 0)));
  const auxiliaryClass = cn(
    "absolute inset-y-0 right-1 my-auto",
    variant === "default" &&
      "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground",
  );
  let primaryLabel = label;
  if (active) {
    primaryLabel = progressText;
  } else if (saved) {
    primaryLabel = t`在文件夹中显示`;
  } else if (retry) {
    primaryLabel = t`重试导出`;
  }

  function start(selection: string[]): void {
    setRevealError(null);
    void transfers.startExport(scope, selection);
  }

  async function activate(): Promise<void> {
    if (disabled) return;
    if (saved && task) {
      setRevealError(null);
      setRevealing(true);
      try {
        await commands.revealVoiceExport(task.id);
      } catch {
        setRevealError(task.id);
      } finally {
        setRevealing(false);
      }
    } else {
      start(retry && attempt ? attempt.ids : ids);
    }
  }

  return (
    <div className="w-52 max-w-full min-w-0" data-slot="voice-export-control">
      <div className="relative">
        <Button
          ref={actionRef}
          type="button"
          size="sm"
          variant={variant}
          className="w-full justify-start pr-9 aria-disabled:cursor-default"
          aria-disabled={disabled}
          onClick={() => void activate()}
        >
          {active && (
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className={
                count ? "size-4 -rotate-90" : "size-4 motion-safe:animate-spin"
              }
            >
              <circle cx="12" cy="12" r="9" opacity="0.35" />
              <circle
                cx="12"
                cy="12"
                r="9"
                pathLength="100"
                strokeLinecap="round"
                strokeDasharray={`${count ? (count.completed / count.total) * 100 : 23} 100`}
              />
            </svg>
          )}
          {saved && <CheckIcon aria-hidden="true" />}
          <span className="min-w-0 truncate" title={primaryLabel}>
            {primaryLabel}
          </span>
        </Button>
        {active && task && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className={auxiliaryClass}
            aria-label={t`取消导出`}
            title={t`取消导出`}
            disabled={transfers.pending || cancelling}
            onClick={() => {
              actionRef.current?.focus();
              void transfers.cancel(task.id);
            }}
          >
            <XIcon />
          </Button>
        )}
        {canExportSelection && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className={auxiliaryClass}
            aria-label={t`再次导出`}
            title={t`再次导出`}
            disabled={transfers.busy}
            onClick={() => {
              actionRef.current?.focus();
              start(ids);
            }}
          >
            <RotateCwIcon />
          </Button>
        )}
      </div>
      {active && (
        <progress
          className="sr-only"
          aria-label={t`音色包导出进度`}
          aria-valuetext={progressText}
          value={count?.completed}
          max={count?.total}
        />
      )}
      <p
        role="status"
        className={
          saved || cancelled
            ? "mt-1 text-xs wrap-anywhere text-muted-foreground"
            : "sr-only"
        }
      >
        {active ? (cancelling ? t`正在取消导出` : t`正在导出音色包`) : null}
        {saved &&
          (task.filename ? (
            <Trans comment="宿主确认已写完的音色包文件名">
              已保存：{task.filename}
            </Trans>
          ) : (
            <Trans>音色包已保存</Trans>
          ))}
        {cancelled && <Trans>导出已取消</Trans>}
      </p>
      {failed &&
        !cancelled &&
        (failure ? (
          <VoiceTransferFailure error={failure} />
        ) : (
          <p role="alert" className="text-xs text-destructive">
            <Trans>音色包导出失败</Trans>
          </p>
        ))}
      {saved && revealError === task.id && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>无法定位已保存的音色包</Trans>
        </p>
      )}
    </div>
  );
}

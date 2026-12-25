import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Ref } from "react";
import { ThinkingIndicator } from "@/components/assistant-ui/elements/thinking-indicator";
import { TriangleAlertIcon, XIcon } from "@/components/icons";
import {
  ModelFailureNotice,
  ResourceProgressPanel,
} from "@/components/models/model-resource-feedback";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  StatusIndicator,
  type StatusTone,
} from "@/components/ui/status-indicator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { StudioJob } from "@/lib/bindings";
import { failureKind, variantOf } from "@/lib/models";
import { AuditionText } from "./audition-text";
import { InlineVoicePreview } from "./inline-voice-preview";

export function StudioJobFeedback({
  job,
  modelName,
  busy = false,
  onCancel,
  onRetry,
  onDismiss,
  onOpenSettings,
  compact,
}: {
  job: StudioJob;
  modelName?: string;
  busy?: boolean;
  onCancel?: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
  onOpenSettings?: () => void;
  compact?: {
    anchor?: Ref<HTMLDivElement>;
    name: string;
    model: string;
    onBind?: () => void;
  };
}) {
  const { t } = useLingui();
  const active = job.state === "Queued" || job.state === "Running";
  const terminal = ["Succeeded", "Cancelled", "Failed"].includes(job.state);
  const preparing = job.request.kind === "prepare_design";
  const resourceProgress =
    job.state === "Running" &&
    job.stage === "downloading" &&
    job.resource != null &&
    ["Downloading", "Preparing", "Paused"].includes(variantOf(job.resource));
  const resourceFailure = job.resource ? failureKind(job.resource) : null;
  let title = t({ comment: "合成一段用于试听的声音", message: "生成试听" });
  if (job.request.kind === "audition") {
    title = modelName || job.request.model || job.request.backend || title;
  }
  if (job.request.kind === "design") title = job.request.name;
  if (preparing)
    title = t({
      comment: "下载音色设计引擎所需资源的任务",
      message: "准备音色设计资源",
    });
  const engine = job.request.kind === "audition" ? null : job.request.engine;
  let runningStatus = t({
    comment: "未提供更细阶段的音色任务",
    message: "处理中",
  });
  if (job.stage === "downloading")
    runningStatus = t({
      comment: "音色任务正在下载所需模型资源",
      message: "准备资源中",
    });
  if (job.stage === "generating")
    runningStatus = t({
      comment: "正在用声音模型合成音频",
      message: "生成音频中",
    });
  if (job.stage === "preparing_voice")
    runningStatus = t({
      comment: "首次试听时在本机生成角色的固定参考，后续复用",
      message: "正在准备角色声音",
    });
  if (job.stage === "loading")
    runningStatus = t({
      comment: "音色任务正在加载模型",
      message: "准备模型中",
    });
  const statuses = {
    Queued: t({ comment: "等待引擎开始执行音色任务", message: "排队中" }),
    Running: runningStatus,
    Cancelling: t({ comment: "等待语音模型安全停止", message: "正在取消…" }),
    Cancelled: t({ comment: "音色任务已被用户取消", message: "已取消" }),
    Failed: t({ comment: "音色任务未成功结束", message: "未完成" }),
    Succeeded: t({ comment: "音色任务的结果已就绪", message: "已完成" }),
  };
  const tones: Record<StudioJob["state"], StatusTone> = {
    Queued: "pending",
    Running: "running",
    Cancelling: "running",
    Cancelled: "stopped",
    Failed: "error",
    Succeeded: "success",
  };
  const displayName = compact?.name ?? title;
  const displaySubtitle = compact?.model ?? engine;
  const inProgress = active || job.state === "Cancelling";
  const hideSucceededStatus = job.state === "Succeeded" && Boolean(job.audio);

  return (
    // biome-ignore lint/a11y/useSemanticElements: This group contains audition job status, text and playback controls, not form fields.
    <div
      ref={compact?.anchor}
      role="group"
      aria-label={displayName}
      data-slot={compact ? "chapter-audition" : "studio-job"}
      data-state={job.state}
      className="flex min-w-0 shrink-0 flex-col gap-2 py-2.5 first:pt-0 last:pb-0"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <p
              data-slot="studio-job-title"
              className="text-xs font-medium wrap-anywhere text-foreground"
            >
              {displayName}
            </p>
            {displaySubtitle && (
              <span
                data-slot="studio-job-subtitle"
                className="text-xs wrap-anywhere text-muted-foreground"
              >
                {displaySubtitle}
              </span>
            )}
          </div>
          {inProgress ? (
            <ThinkingIndicator
              role="status"
              label={statuses[job.state]}
              className="mt-1 text-xs"
            />
          ) : !hideSucceededStatus ? (
            <StatusIndicator
              tone={tones[job.state]}
              role="status"
              className="mt-1"
            >
              {statuses[job.state]}
            </StatusIndicator>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {active && onCancel && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              <Trans comment="停止当前后台音色任务">取消任务</Trans>
            </Button>
          )}
          {(job.state === "Failed" || job.state === "Cancelled") && onRetry && (
            <Button
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={onRetry}
            >
              <Trans comment="使用原始参数重新发起一个音色任务">重新尝试</Trans>
            </Button>
          )}
          {job.state === "Succeeded" && job.audio && compact?.onBind && (
            <Button size="xs" disabled={busy} onClick={compact.onBind}>
              <Trans>绑定</Trans>
            </Button>
          )}
          {terminal && onDismiss && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground"
                    disabled={busy}
                    aria-label={t({
                      comment: "移除已结束的音色任务记录",
                      message: "关闭结果",
                    })}
                    onClick={onDismiss}
                  />
                }
              >
                <XIcon aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>
                <Trans comment="移除已结束的音色任务记录">关闭结果</Trans>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
      {job.request.kind === "audition" ? (
        <AuditionText text={job.request.text} />
      ) : (
        job.request.kind === "design" && (
          <p className="line-clamp-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
            {job.request.text}
          </p>
        )
      )}
      {resourceProgress && job.resource && (
        <ResourceProgressPanel resource={job.resource} />
      )}
      {active && !compact && job.stage === "preparing_voice" && (
        <p className="text-xs leading-5 text-muted-foreground">
          <Trans>首次使用需要生成参考音频，之后会自动复用。</Trans>
        </p>
      )}
      {job.state === "Succeeded" && preparing && (
        <p className="text-xs leading-5 text-muted-foreground">
          <Trans>资源已准备完成，可以返回音色创建继续生成。</Trans>
        </p>
      )}
      {job.state === "Succeeded" && job.audio && (
        <InlineVoicePreview
          audioId={job.audio}
          name={displayName}
          label={t({
            comment: "播放音色任务生成的音频",
            message: "播放结果",
          })}
          disabled={busy}
        />
      )}
      {job.state === "Failed" &&
        (resourceFailure ? (
          <ModelFailureNotice
            failure={resourceFailure}
            onOpenSettings={onOpenSettings}
          />
        ) : compact ? (
          <p role="alert" className="text-xs text-destructive">
            <Trans>音色任务未能完成</Trans>
          </p>
        ) : (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md bg-destructive/5 px-2.5 py-2"
            data-slot="studio-failure"
          >
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="min-w-0 space-y-1.5">
              <p className="text-xs font-medium text-foreground">
                <Trans>音色任务未能完成</Trans>
              </p>
              <p className="text-xs leading-5 text-muted-foreground">
                {preparing ? (
                  <Trans>请检查下载源与存储位置后重试。</Trans>
                ) : (
                  <Trans>
                    本次任务没有生成可用结果。请检查模型资源和计算设备，再重试生成。
                  </Trans>
                )}
              </p>
              {preparing && onOpenSettings ? (
                <Button variant="link" size="xs" onClick={onOpenSettings}>
                  <Trans>检查存储与下载源</Trans>
                </Button>
              ) : !preparing ? (
                <Link
                  to="/models"
                  search={
                    job.request.kind === "audition"
                      ? { model: `${job.request.backend}/${job.request.model}` }
                      : {}
                  }
                  className={buttonVariants({ size: "xs", variant: "outline" })}
                >
                  <Trans comment="查看导致音色任务无法执行的模型资源">
                    检查模型资源
                  </Trans>
                </Link>
              ) : null}
            </div>
          </div>
        ))}
    </div>
  );
}

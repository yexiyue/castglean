import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { TriangleAlertIcon } from "@/components/icons";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import { TaskProgress, TaskRing } from "@/components/task-progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ResourceState } from "@/lib/bindings";
import {
  type FailureKind,
  formatBytes,
  missingBytes,
  preparationPhaseLabels,
  resourceProgress,
} from "@/lib/models";

const failureGuidance = {
  Network: {
    title: msg`无法连接下载源`,
    description: msg`检查网络连接，或更换下载源后重试。`,
    action: msg`检查下载源`,
  },
  Auth: {
    title: msg`下载源拒绝访问`,
    description: msg`该下载源不允许匿名访问此模型，请更换下载源后重试。`,
    action: msg`检查下载源`,
  },
  RateLimited: {
    title: msg`下载请求过于频繁`,
    description: msg`下载源暂时限制了请求，请稍后重试或检查下载源。`,
    action: msg`检查下载源`,
  },
  NotFound: {
    title: msg`下载源中未找到模型文件`,
    description: msg`检查下载源是否包含此模型，或切换下载源后重试。`,
    action: msg`检查下载源`,
  },
  Disk: {
    title: msg`无法写入模型目录`,
    description: msg`检查可用磁盘空间和目录写入权限，再重新准备资源。`,
    action: msg`检查存储目录`,
  },
  Cache: {
    title: msg`模型缓存不可用`,
    description: msg`检查缓存目录是否可访问，必要时选择其他目录后重试。`,
    action: msg`检查存储目录`,
  },
  Integrity: {
    title: msg`模型资源未通过校验`,
    description: msg`当前资源不能使用，请重新准备。若再次失败，可更换下载源后重试。`,
    action: msg`检查下载源`,
  },
  PlanChanged: {
    title: msg`模型准备需求已变化`,
    description: msg`重新确认最新的下载体积和磁盘需求后，再开始准备。`,
    action: null,
  },
  Busy: {
    title: msg`模型资源正被其他任务占用`,
    description: msg`等待相关任务结束后重试，无需重复发起下载。`,
    action: null,
  },
  Internal: {
    title: msg`模型准备未能完成`,
    description: msg`请重试准备。若仍然失败，请重启应用后再次尝试。`,
    action: null,
  },
} satisfies Record<
  FailureKind,
  {
    title: ReturnType<typeof msg>;
    description: ReturnType<typeof msg>;
    action: ReturnType<typeof msg> | null;
  }
>;

export function ModelFailureNotice({
  failure,
  onOpenSettings,
}: {
  failure: FailureKind;
  onOpenSettings?: (section: "storage") => void;
}) {
  const { t } = useLingui();
  const guidance = failureGuidance[failure];
  return (
    <Alert data-slot="model-failure" variant="destructive">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>{t(guidance.title)}</AlertTitle>
      <AlertDescription>
        <p>{t(guidance.description)}</p>
        {guidance.action && onOpenSettings && (
          <Button
            variant="link"
            size="xs"
            onClick={() => onOpenSettings("storage")}
          >
            {t(guidance.action)}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

function RemainingTime({ seconds }: { seconds: number }) {
  if (seconds < 60) return <Trans>剩余不足 1 分钟</Trans>;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return <Trans>约剩 {minutes} 分钟</Trans>;
  const hours = Math.floor(minutes / 60);
  const extra = minutes % 60;
  if (!extra) return <Trans>约剩 {hours} 小时</Trans>;
  return (
    <Trans>
      约剩 {hours} 小时 {extra} 分钟
    </Trans>
  );
}

/** Use a ring in a status column and a line below the full-width card title. */
export function ResourceStatus({
  resource,
  name,
  layout = "row",
}: {
  resource: ResourceState;
  name: string;
  layout?: "row" | "card" | "compact";
}) {
  const { t } = useLingui();
  const progress = resourceProgress(resource);
  if (progress) {
    const label = t(progress.label);
    const { speed, current, unit, total } = progress;
    const detail =
      speed != null
        ? `${formatBytes(speed)}/s`
        : current != null && total == null && unit === "bytes"
          ? formatBytes(current)
          : null;
    const Meter = layout === "card" ? TaskProgress : TaskRing;
    return (
      <Meter
        name={`${name} · ${label}`}
        label={label}
        current={current}
        total={total}
        paused={progress.paused}
        detail={layout === "compact" ? null : detail}
      />
    );
  }
  const missing = missingBytes(resource);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <ResourceStateBadge resource={resource} />
      {missing != null && missing > 0 && (
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatBytes(missing)}
        </span>
      )}
    </div>
  );
}

export function ResourceProgressPanel({
  resource,
  inline = false,
}: {
  resource: ResourceState;
  inline?: boolean;
}) {
  const { t } = useLingui();
  if (typeof resource === "string") return null;
  if (resource.Interrupted) {
    return (
      <div
        role="status"
        className="flex flex-col gap-1 text-sm"
        data-slot="model-progress"
      >
        <p className="font-medium">
          <Trans>准备已中断</Trans> ·{" "}
          {t(preparationPhaseLabels[resource.Interrupted.phase])}
        </p>
        <p className="text-xs text-muted-foreground">
          <Trans>继续准备前会重新确认资源需求。</Trans>
        </p>
      </div>
    );
  }
  const progress = resourceProgress(resource);
  if (!progress) return null;
  const { current, total, file, paused, speed, remaining, unit } = progress;
  const label = t(progress.label);
  const activity = resource.Downloading?.activity;
  const platform =
    !paused && activity?.phase === "Transferring" ? activity.platform : null;
  const provider =
    platform &&
    {
      ModelScope: t`魔搭`,
      Modelers: t`魔乐`,
      GitCode: "GitCode",
      HuggingFace: "Hugging Face",
      MirrorCom: "hf-mirror.com",
      MirrorNet: "hf-mirror.net",
      Other: t`指定来源`,
    }[platform];
  const platformName =
    activity?.switched && provider ? t`已换源 · ${provider}` : provider;
  const received =
    activity?.phase === "Transferring" ? activity.received_bytes : null;
  const detail =
    speed != null || remaining != null ? (
      <>
        {speed != null && `${formatBytes(speed)}/s`}
        {speed != null && remaining != null && " · "}
        {remaining != null && <RemainingTime seconds={remaining} />}
      </>
    ) : received != null && received > 0 && !paused ? (
      <Trans>当前文件本次已接收 {formatBytes(received)}</Trans>
    ) : null;
  return (
    <div data-slot="model-progress" className="flex min-w-0 flex-col gap-2">
      <TaskProgress
        label={label}
        name={
          unit === "bytes" &&
          resource.Downloading?.activity?.phase !== "Verifying"
            ? t`下载进度`
            : label
        }
        current={current}
        total={total}
        unit={unit}
        paused={paused}
        detail={
          platformName ? (
            <>
              {platformName}
              {detail && " · "}
              {detail}
            </>
          ) : (
            detail
          )
        }
      />
      {!inline && file && (
        <p title={file} className="truncate text-xs text-muted-foreground">
          {file}
        </p>
      )}
      {!inline && paused && (
        <p className="text-xs text-muted-foreground">
          <Trans>已保留下载进度。</Trans>
        </p>
      )}
    </div>
  );
}

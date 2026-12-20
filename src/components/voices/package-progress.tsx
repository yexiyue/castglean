import { useLingui } from "@lingui/react/macro";
import { ResourceProgressPanel } from "@/components/models/model-resource-feedback";
import { TaskProgress } from "@/components/task-progress";
import type { SourceProgress } from "@/hooks/use-voice-package-source";

export function PackageProgress({ progress }: { progress: SourceProgress }) {
  const { t } = useLingui();
  switch (progress.stage) {
    case "models":
      if (progress.model?.resource) {
        return <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs wrap-anywhere text-muted-foreground">{progress.model.name}</span>
          <ResourceProgressPanel resource={progress.model.resource} />
        </div>;
      }
      return <TaskProgress label={progress.model?.name ?? t`正在核对绑定…`} />;
    case "connecting":
      return <TaskProgress label={t`正在获取音色包…`} />;
    case "retrieving":
      return <TaskProgress
        label={t`获取音色包（${progress.index}/${progress.packages}）`}
        current={progress.bytes}
        total={progress.total}
        unit="bytes"
      />;
    case "verifying":
      return <TaskProgress
        label={t`校验音色包`}
        current={progress.checked}
        total={progress.packages}
        unit="items"
      />;
  }
}

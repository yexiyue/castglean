import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { AssistantActivity } from "@/components/assistant-ui/elements/reasoning";
import { commands, type Progress_Serialize } from "@/lib/bindings";

export function ChapterAnalysisTask({
  runId,
  chapterTitle,
  sequence,
  runStatus,
}: {
  runId?: string;
  chapterTitle?: string;
  sequence?: number;
  runStatus?: string;
}) {
  const { t } = useLingui();
  const status = runStatus;
  const active = status === "running" || status === "cancelling";
  const showProgress =
    active ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled";
  const [progress, setProgress] = useState<Progress_Serialize | null>(null);

  // Committed checkpoints advance the session cursor. Keep the last known
  // counts visible while reading again, but discard replies after unmount.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The session cursor invalidates the host projection.
  useEffect(() => {
    if (!runId || !showProgress) return;
    let live = true;
    void commands.chapterAnalysisProgress(runId).then(
      (value) => {
        if (live) setProgress(value);
      },
      () => {
        if (live) setProgress(null);
      },
    );
    return () => {
      live = false;
    };
  }, [runId, sequence, showProgress]);

  let label = t`等待开始`;
  if (status === "cancelled") {
    label = t`分析已取消`;
  } else if (status === "interrupted" || status === "failed") {
    label = status === "interrupted" ? t`分析已中断` : t`分析失败`;
  } else if (status === "succeeded") {
    label = t`分析已完成`;
  } else if (status === "suspended" || status === "waiting_for_input") {
    label = t`等待用户回答`;
  } else if (active) {
    if (status === "cancelling" || runStatus === "cancelling") {
      label = t`正在停止`;
    } else if (
      progress &&
      progress.total > 0 &&
      progress.completed === progress.total
    ) {
      label = t`正在保存分析结果…`;
    } else if (progress?.agent) {
      label = progress.agent.stage === "review" ? t`正在预审` : t`正在标注`;
    } else {
      label = t`正在准备分析…`;
    }
  }

  const title = chapterTitle ? t`章节分析 · ${chapterTitle}` : t`章节分析`;
  return (
    <section
      data-analysis-run={runId}
      aria-label={title}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex flex-wrap items-center gap-x-2">
        {active ? (
          <AssistantActivity active label={label} />
        ) : (
          <span role="status" className="text-xs text-muted-foreground">
            {label}
          </span>
        )}
        {showProgress && progress && progress.total > 0 ? (
          <span className="text-xs text-muted-foreground">
            <Trans>
              已完成 {progress.completed} / {progress.total} 个原文窗口
            </Trans>
          </span>
        ) : null}
      </div>
    </section>
  );
}

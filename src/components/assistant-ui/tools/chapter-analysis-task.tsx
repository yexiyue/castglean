import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { AssistantActivity } from "@/components/assistant-ui/elements/reasoning";
import { commands, type Progress_Serialize } from "@/lib/bindings";

export function ChapterAnalysisTask({
  runId,
  chapterTitle,
  sequence,
  runStatus: status,
  poll = false,
  inline = false,
}: {
  runId?: string;
  chapterTitle?: string;
  sequence?: number;
  runStatus?: string;
  poll?: boolean;
  inline?: boolean;
}) {
  const { t } = useLingui();
  const active = status === "running" || status === "cancelling";
  const pollProgress = poll && active;
  const showProgress =
    active ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled";
  const [observation, setObservation] = useState<{
    runId: string;
    progress: Progress_Serialize | null;
  }>();
  const progress = observation?.runId === runId ? observation?.progress : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: The session cursor invalidates the host projection for conversation runs.
  useEffect(() => {
    if (!runId || !showProgress) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const progress = await commands
        .chapterAnalysisProgress(runId)
        .catch(() => null);
      if (!live) return;
      setObservation({ runId, progress });
      if (pollProgress) timer = setTimeout(() => void read(), 800);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [runId, sequence, showProgress, pollProgress]);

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
    if (status === "cancelling") {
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
  const windows = showProgress && progress && progress.total > 0 && (
    <Trans>已完成 {progress.completed} / {progress.total} 个原文窗口</Trans>
  );
  if (inline) {
    return (
      <span role="status" data-analysis-run={runId} aria-label={title}>
        {label}{windows && <> · {windows}</>}
      </span>
    );
  }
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
        {windows ? (
          <span className="text-xs text-muted-foreground">
            {windows}
          </span>
        ) : null}
      </div>
    </section>
  );
}

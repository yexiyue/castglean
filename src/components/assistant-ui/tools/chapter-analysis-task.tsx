import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { z } from "zod";
import { AssistantActivity } from "@/components/assistant-ui/elements/reasoning";
import { parseToolResult } from "@/components/assistant-ui/tools/tool-result";
import { taskStateOf } from "@/components/assistant-ui/utils/task";
import { useAnalysisProgress } from "@/hooks/use-analysis-progress";
import type { RunStatus } from "@/lib/bindings";

const chapterList = z.array(z.string()).min(1).max(8);
const chapterResults = z.object({
  chapters: z
    .array(z.object({ chapter_id: z.string(), error: z.string().optional() }))
    .max(8),
});

export function ChapterListProgress({
  part,
  runId,
  chapterTitle,
}: {
  part: ToolCallMessagePartProps;
  runId?: string | null;
  chapterTitle?: (id: string) => string | undefined;
}) {
  const { t } = useLingui();
  if (part.isError) return null;
  if (runId && taskStateOf(part) === "working") {
    const ids = chapterList.safeParse(part.args.chapter_ids);
    if (!ids.success) return null;
    return Array.from(new Set(ids.data), (chapterId) => (
      <ChapterPhase
        key={chapterId}
        runId={runId}
        chapterId={chapterId}
        title={chapterTitle?.(chapterId)}
      />
    ));
  }
  const result = chapterResults.safeParse(parseToolResult(part.result)?.output);
  if (!result.success) return null;
  // Published versions are already rendered by the owning reply. Never
  // display provider error text, even for a partially successful call.
  return result.data.chapters
    .filter((row) => row.error)
    .map(({ chapter_id }) => (
      <p
        key={chapter_id}
        role="status"
        className="text-sm text-muted-foreground"
      >
        {chapterTitle?.(chapter_id) ?? t`章节`} · {t`分析失败`}
      </p>
    ));
}

function ChapterPhase({
  runId,
  chapterId,
  title,
}: {
  runId: string;
  chapterId: string;
  title?: string;
}) {
  const { t } = useLingui();
  const target = useMemo(
    () => ({ type: "assistant" as const, runId, chapterId }),
    [runId, chapterId],
  );
  const { progress, readFailed } = useAnalysisProgress(target, true);
  if (!progress?.agent && !readFailed) return null;
  let stage = progress?.agent?.stage === "review" ? t`正在预审` : t`正在标注`;
  if (readFailed) stage = t`暂时无法读取分析进度`;
  return (
    <p className="text-xs text-muted-foreground">
      {title ?? t`章节`} · {stage}
    </p>
  );
}

export function ChapterAnalysisTask({
  jobId,
  chapterTitle,
  status,
}: {
  jobId: string;
  chapterTitle: string;
  status: RunStatus;
}) {
  const { t } = useLingui();
  const active = status === "running" || status === "cancelling";
  const showProgress =
    active ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled";
  const target = useMemo(
    () => (showProgress ? { type: "job" as const, id: jobId } : null),
    [showProgress, jobId],
  );
  const { progress, readFailed } = useAnalysisProgress(target, active);

  let label = t`等待开始`;
  if (status === "cancelled") {
    label = t`分析已取消`;
  } else if (status === "interrupted" || status === "failed") {
    label = status === "interrupted" ? t`分析已中断` : t`分析失败`;
  } else if (status === "succeeded") {
    label = t`分析已完成`;
  } else if (active) {
    if (status === "cancelling") {
      label = t`正在停止`;
    } else if (readFailed) {
      label = t`暂时无法读取分析进度`;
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
    <Trans>
      已完成 {progress.completed} / {progress.total} 个原文窗口
    </Trans>
  );
  return (
    <section
      data-analysis-job={jobId}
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
          <span className="text-xs text-muted-foreground">{windows}</span>
        ) : null}
      </div>
    </section>
  );
}

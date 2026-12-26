import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { AssistantActivity } from "@/components/assistant-ui/elements/reasoning";
import { ChapterAnalysisTask } from "@/components/assistant-ui/tools/chapter-analysis-task";
import { XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { CircularProgress } from "@/components/ui/progress";
import { useBatchAction, useListeningBatch } from "@/hooks/use-listening-batch";
import type {
  BatchChapter_Serialize,
  Configuration,
  ListeningBatch_Serialize as Batch,
} from "@/lib/bindings";
import { focusNeighborAfterRemoval } from "@/lib/focus-neighbor";
import {
  resumeListeningBatch,
  stopListeningBatch,
} from "@/lib/listening-ahead";
import { batchStatusText, listeningStage } from "@/lib/listening-status";

export function activeBatchChapter(
  batch: Batch,
): BatchChapter_Serialize | undefined {
  if (batch.total === 1) return batch.chapters[0];
  if (batch.status === "running") {
    return batch.chapters.find((chapter) =>
      [
        "checking",
        "analyzing",
        "casting",
        "waiting_for_audio",
        "generating",
      ].includes(chapter.stage),
    );
  }
  return batch.chapters.find((chapter) => chapter.stage === "failed");
}

export function activeAnalysisJob(
  batch: Batch,
  chapter: BatchChapter_Serialize | undefined,
) {
  if (batch.status !== "running" || chapter?.stage !== "analyzing")
    return undefined;
  return batch.analysisJobs[chapter.chapterId];
}

/** 批次就绪章数。播放栏左区与播放列表浮层共用同一句，浮层打开时左区不再重复显示。 */
export function BatchCount({ batch }: { batch: Batch }) {
  return (
    <Trans>
      已就绪 {batch.ready}/{batch.total} 章
    </Trans>
  );
}

export function BatchSummary({ batch }: { batch: Batch }) {
  const { t, i18n } = useLingui();
  const stateSuffix =
    batch.status === "stopped" || batch.status === "interrupted"
      ? batchStatusText({ status: batch.status, failed: 0 }, i18n)
      : null;
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
      {batch.status === "running" && batch.ready < batch.total && (
        <CircularProgress
          aria-hidden
          value={batch.ready}
          max={batch.total}
          className="text-foreground"
        />
      )}
      <span role="status">
        <BatchCount batch={batch} />
        {batch.failed > 0 && ` · ${t`${batch.failed} 章失败`}`}
        {stateSuffix && ` · ${stateSuffix}`}
      </span>
    </div>
  );
}

export function BatchResult({
  projectId,
  batchId,
}: {
  projectId: string;
  batchId: string;
}) {
  const { batch, failed, refresh } = useListeningBatch(projectId, batchId);
  const { i18n } = useLingui();
  if (!batch)
    return failed ? (
      <Button size="xs" variant="ghost" onClick={() => void refresh()}>
        <Trans>重读章节进度</Trans>
      </Button>
    ) : null;
  const single = batch.total === 1;
  const current = activeBatchChapter(batch);
  const analysisJob = activeAnalysisJob(batch, current);
  return (
    <div
      data-slot="listening-batch-card"
      data-batch-id={batch.id}
      className="flex min-w-0 flex-col items-start gap-1.5 text-sm"
    >
      {!single && <BatchSummary batch={batch} />}
      {failed && (
        <Button size="xs" variant="ghost" onClick={() => void refresh()}>
          <Trans>无法更新收听进度，点击重试</Trans>
        </Button>
      )}
      {current && (
        <>
          <div className="wrap-anywhere">
            <span className="font-medium">{current.title}</span>
            {!analysisJob && (
              <span
                className={
                  current.error ? "text-destructive" : "text-muted-foreground"
                }
              >
                {" · "}
                {listeningStage(current, batch.status, i18n)}
              </span>
            )}
          </div>
          {analysisJob && (
            <ChapterAnalysisTask
              key={analysisJob.id}
              jobId={analysisJob.id}
              status={analysisJob.status}
              chapterTitle={current.title}
            />
          )}
        </>
      )}
      {batch.settingsSaveFailed && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>已按多角色收听，本书的默认朗读方式未能保存。</Trans>
        </p>
      )}
    </div>
  );
}

export function ListeningBatchBanner({
  projectId,
  configuration,
  settingsReady,
}: {
  projectId: string | undefined;
  configuration: Configuration | null;
  settingsReady: boolean;
}) {
  const { batch, refresh } = useListeningBatch(projectId);
  const { t, i18n } = useLingui();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const {
    busy,
    failed: actionFailed,
    run: runAction,
  } = useBatchAction(refresh);

  if (!batch) return null;
  const running = batch.status === "running";
  const finishedCleanly =
    batch.status === "finished" &&
    batch.failed === 0 &&
    batch.ready === batch.total;
  if (finishedCleanly) return null;

  const stateKey = `${batch.id}:${batch.status}:${batch.ready}:${batch.failed}`;
  if (!running && dismissedKey === stateKey) return null;

  const current = activeBatchChapter(batch);
  const analysisJob = activeAnalysisJob(batch, current);
  const resumable = !running && batch.ready < batch.total;
  const canResume = resumable && !busy && settingsReady;

  function renderStatus(activeBatch: Batch) {
    if (analysisJob && current) {
      return (
        <ChapterAnalysisTask
          key={analysisJob.id}
          jobId={analysisJob.id}
          status={analysisJob.status}
          chapterTitle={current.title}
        />
      );
    }
    if (running) {
      const label = current
        ? listeningStage(current, activeBatch.status, i18n)
        : t`正在准备收听`;
      return <AssistantActivity active label={label} />;
    }
    const text = current
      ? listeningStage(current, activeBatch.status, i18n)
      : batchStatusText(activeBatch, i18n);
    if (!text) return null;
    return (
      <div
        role="status"
        className={
          current?.error || activeBatch.failed > 0
            ? "text-destructive"
            : "text-muted-foreground"
        }
      >
        {text}
      </div>
    );
  }

  return (
    <section
      aria-label={t`后台收听任务`}
      data-slot="listening-batch-banner"
      data-batch-id={batch.id}
      className="flex shrink-0 flex-col gap-1.5 border-b bg-muted/25 px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className="min-w-0 truncate font-medium text-foreground"
            title={current?.title}
          >
            {current?.title ?? <Trans>连续收听</Trans>}
          </span>
          {batch.total > 1 && (
            <span className="shrink-0 text-muted-foreground tabular-nums">
              <BatchCount batch={batch} />
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {running && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void runAction(() =>
                  stopListeningBatch(batch.projectId, batch.id),
                )
              }
            >
              <Trans>停止生成</Trans>
            </Button>
          )}
          {resumable && (
            <Button
              size="xs"
              variant="outline"
              disabled={!canResume}
              onClick={() =>
                void runAction(() =>
                  resumeListeningBatch(
                    batch.projectId,
                    batch.id,
                    configuration,
                  ),
                )
              }
            >
              <Trans>继续制作</Trans>
            </Button>
          )}
          {!running && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t`关闭提示`}
              onClick={(event) => {
                const restoreFocus = focusNeighborAfterRemoval(
                  event.currentTarget,
                );
                setDismissedKey(stateKey);
                restoreFocus();
              }}
            >
              <XIcon />
            </Button>
          )}
        </div>
      </div>
      {renderStatus(batch)}
      {actionFailed && (
        <p role="alert" className="text-destructive">
          <Trans>未能读取或更新连续收听任务</Trans>
        </p>
      )}
      {batch.settingsSaveFailed && (
        <p role="status" className="text-muted-foreground">
          <Trans>已按多角色收听，本书的默认朗读方式未能保存。</Trans>
        </p>
      )}
    </section>
  );
}

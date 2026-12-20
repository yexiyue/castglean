import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { BatchSummary } from "@/components/listening/batch-progress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import { commands } from "@/lib/bindings";
import { startListeningRange } from "@/lib/listening-batch-start";

export function QueueProduction({
  queue: { workspace, chapters, batch, refresh, failed: readFailed },
  viewAnalysis,
}: {
  queue: Pick<
    PlaybackQueueState,
    "workspace" | "chapters" | "batch" | "refresh" | "failed"
  >;
  viewAnalysis: (projectId: string, batchId: string) => void;
}) {
  const { t } = useLingui();
  const at =
    workspace?.chapters.findIndex((c) => c.id === workspace.chapterId) ?? -1;
  const remaining = !workspace || at < 0 ? 0 : workspace.chapters.length - at;
  const [count, setCount] = useState(String(Math.min(3, remaining)));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = batch?.status === "running";
  const resumable = batch && !running && batch.ready < batch.total;
  const showAnalysis = batch && Object.keys(batch.analysisJobs).length > 0;
  // A completed single chapter in a longer book already has its own row.
  const hasSummary =
    batch &&
    (batch.status !== "finished" ||
      batch.total !== 1 ||
      batch.ready !== 1 ||
      !chapters ||
      chapters.length <= 1 ||
      !chapters.some((chapter) => chapter.id === batch.chapters[0]?.chapterId));
  if (
    !hasSummary &&
    !showAnalysis &&
    !batch?.settingsSaveFailed &&
    !readFailed &&
    remaining < 2
  )
    return null;

  async function submit(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await action();
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const size = Number(count);
  const canProduce = !busy && workspace?.settingsReady;
  const canStart =
    canProduce && Number.isInteger(size) && size >= 2 && size <= remaining;
  return (
    <footer className="grid shrink-0 gap-2 border-t px-3.5 py-2.5">
      {batch && (
        <>
          {(hasSummary || showAnalysis) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {hasSummary && <BatchSummary batch={batch} />}
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                {showAnalysis && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => viewAnalysis(batch.projectId, batch.id)}
                  >
                    <Trans comment="Opens the continuous listening batch's speaker analysis in the project assistant">
                      查看分析
                    </Trans>
                  </Button>
                )}
                {workspace && (running || resumable) && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={running ? busy : !canProduce}
                    onClick={() =>
                      void submit(() =>
                        running
                          ? commands.listeningBatchStop(
                              batch.projectId,
                              batch.id,
                            )
                          : commands.listeningBatchResume(
                              batch.projectId,
                              batch.id,
                              workspace.configuration,
                            ),
                      )
                    }
                  >
                    {running ? (
                      <Trans>停止生成</Trans>
                    ) : (
                      <Trans>继续制作</Trans>
                    )}
                  </Button>
                )}
              </div>
            </div>
          )}
          {batch.settingsSaveFailed && (
            <p role="status" className="text-xs text-muted-foreground">
              <Trans>已按多角色收听，本书的默认朗读方式未能保存。</Trans>
            </p>
          )}
        </>
      )}
      {readFailed && (
        <Button
          size="xs"
          variant="ghost"
          className="justify-self-start"
          onClick={() => void refresh()}
        >
          <Trans>重读章节进度</Trans>
        </Button>
      )}
      {workspace && !running && remaining >= 2 && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canStart) return;
            void submit(() =>
              startListeningRange({
                projectId: workspace.projectId,
                firstChapterId: workspace.chapterId,
                target: { kind: "book_range", count: size },
                configuration: workspace.configuration,
                narrator: workspace.narrator,
              }),
            );
          }}
        >
          <span
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            title={workspace.chapters[at].title}
          >{t`从「${workspace.chapters[at].title}」起`}</span>
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            <Input
              type="number"
              min={2}
              max={remaining}
              step={1}
              required
              aria-label={t`连续收听章数`}
              value={count}
              className="h-7 w-15 rounded-md px-1.5 text-center tabular-nums"
              onChange={(event) => setCount(event.target.value)}
            />
            <Trans>章</Trans>
          </span>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!canStart}
          >
            <Trans>生成并连播</Trans>
          </Button>
        </form>
      )}
      {failed && (
        <span role="alert" className="text-xs text-destructive">
          <Trans>未能读取或更新连续收听任务</Trans>
        </span>
      )}
    </footer>
  );
}

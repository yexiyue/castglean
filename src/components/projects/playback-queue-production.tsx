import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { BatchSummary } from "@/components/listening/batch-progress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBatchAction } from "@/hooks/use-listening-batch";
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import { commands } from "@/lib/bindings";
import { startListeningRange } from "@/lib/listening-batch-start";

export function QueueProduction({
  queue: {
    workspace,
    batch,
    hasVisibleBatch,
    refresh,
    failed: readFailed,
  },
  onReturn,
}: {
  queue: Pick<
    PlaybackQueueState,
    "workspace" | "batch" | "hasVisibleBatch" | "refresh" | "failed"
  >;
  onReturn?: () => void;
}) {
  const { t } = useLingui();
  const at =
    workspace?.chapters.findIndex((c) => c.id === workspace.chapterId) ?? -1;
  const remaining = !workspace || at < 0 ? 0 : workspace.chapters.length - at;
  const [count, setCount] = useState(String(Math.min(3, remaining)));
  const { busy, failed, run: submit } = useBatchAction(refresh);
  const running = batch?.status === "running";
  const resumable = batch && !running && batch.ready < batch.total;
  const hasSummary = hasVisibleBatch && Boolean(batch);
  if (
    !hasSummary &&
    !batch?.settingsSaveFailed &&
    !readFailed &&
    remaining < 2 &&
    !onReturn
  )
    return null;
  const size = Number(count);
  const canProduce = !busy && workspace?.settingsReady;
  const canStart =
    canProduce && Number.isInteger(size) && size >= 2 && size <= remaining;
  return (
    <footer className="flex min-w-0 shrink-0 flex-col gap-2 border-t bg-muted/20 px-3.5 py-2.5">
      {batch && (
        <>
          {hasSummary && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <BatchSummary batch={batch} />
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                {(running || (workspace && resumable)) && (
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
                              workspace?.configuration ?? null,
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
                {onReturn && (
                  <Button size="xs" variant="ghost" onClick={onReturn}>
                    <Trans>返回原书</Trans>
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
      {!hasSummary && onReturn && (
        <div className="flex justify-end">
          <Button size="xs" variant="ghost" onClick={onReturn}>
            <Trans>返回原书</Trans>
          </Button>
        </div>
      )}
      {readFailed && (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={() => void refresh()}
        >
          <Trans>重读章节进度</Trans>
        </Button>
      )}
      {workspace && !running && remaining >= 2 && (
        <form
          className="flex min-w-0 flex-col gap-2"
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
            className="truncate text-xs text-muted-foreground"
            title={workspace.chapters[at].title}
          >{t`从「${workspace.chapters[at].title}」起`}</span>
          <div className="flex items-center justify-between gap-2">
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Input
                type="number"
                min={2}
                max={remaining}
                step={1}
                required
                aria-label={t`连续收听章数`}
                value={count}
                className="h-7 w-16 rounded-md px-1.5 text-center tabular-nums"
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
          </div>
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

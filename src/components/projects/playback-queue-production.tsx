import { Trans, useLingui } from "@lingui/react/macro";
import { BatchSummary } from "@/components/listening/batch-progress";
import { Button } from "@/components/ui/button";
import { useBatchAction } from "@/hooks/use-listening-batch";
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import { stopListeningBatch } from "@/lib/listening-ahead";
import { trackQueueAction } from "@/lib/telemetry";
import { QueueClear } from "./playback-queue-actions";
import { QueueRange } from "./playback-queue-range";

export function QueueProduction({
  queue: {
    workspace,
    management,
    batch,
    hasVisibleBatch,
    refresh,
    failed: readFailed,
  },
  onReturn,
}: {
  queue: Pick<
    PlaybackQueueState,
    | "workspace"
    | "batch"
    | "hasVisibleBatch"
    | "refresh"
    | "failed"
    | "management"
  >;
  onReturn?: () => void;
}) {
  const { t } = useLingui();
  const { busy: submitting, failed, run: submit } = useBatchAction(refresh);
  const busy = submitting || management?.busy;
  const running = batch?.status === "running";
  const resumable =
    management && batch && !running && batch.ready + batch.failed < batch.total;
  const hasSummary = hasVisibleBatch && Boolean(batch);
  if (
    !management &&
    !hasSummary &&
    !batch?.settingsSaveFailed &&
    !readFailed &&
    !onReturn
  )
    return null;
  const canProduce = !busy && workspace?.settingsReady;
  return (
    <footer className="flex max-h-[min(20rem,65%)] min-w-0 shrink-0 flex-col gap-2 overflow-y-auto overscroll-contain border-t bg-muted/20 px-3.5 py-2.5">
      {batch && (
        <>
          {hasSummary && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <BatchSummary batch={batch} />
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                {(running || resumable) && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={running ? busy : !canProduce}
                    title={running ? t`暂停生成，稍后可继续制作` : undefined}
                    onClick={async () => {
                      if (management) {
                        await management.act(
                          "",
                          running ? "pause" : "continue",
                        );
                        return;
                      }
                      await submit(() =>
                        trackQueueAction("pause", () =>
                          stopListeningBatch(batch.projectId, batch.id),
                        ),
                      );
                    }}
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
      {management?.error && (
        <div className="flex items-center gap-2">
          <p
            role="alert"
            className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive"
          >
            {management.error}
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={management.refresh}
          >
            <Trans>刷新</Trans>
          </Button>
        </div>
      )}
      {workspace && management && (
        <div className="flex flex-wrap items-center gap-1">
          {hasSummary && batch && batch.ready < batch.total && (
            <>
              {batch.failed > 0 && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canProduce}
                  onClick={async () => {
                    await management.act("", "retry_failed");
                  }}
                >
                  <Trans>重试全部失败章节</Trans>
                </Button>
              )}
              <QueueClear key={batch.id} management={management} />
            </>
          )}
          <QueueRange
            key={JSON.stringify([batch?.id, hasSummary, management.rangeStart])}
            workspace={workspace}
            management={management}
            batch={hasSummary ? (batch ?? undefined) : undefined}
          />
        </div>
      )}
      {failed && (
        <span role="alert" className="text-xs text-destructive">
          <Trans>未能读取或更新连续收听任务</Trans>
        </span>
      )}
    </footer>
  );
}

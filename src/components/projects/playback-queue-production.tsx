import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type ListeningBatch_Serialize as Batch,
  type ChapterAudioMode,
  type Configuration,
  commands,
  type VoiceRef,
} from "@/lib/bindings";
import { startListeningRange } from "@/lib/listening-batch-start";

export type QueueWorkspace = {
  projectId: string;
  chapters: { id: string; title: string }[];
  chapterId: string;
  mode: ChapterAudioMode;
  narrator: VoiceRef | null;
  configuration: Configuration | null;
};

export function QueueProduction({
  workspace,
  batch,
  refresh,
}: {
  workspace: QueueWorkspace;
  batch: Batch | null;
  refresh: () => Promise<void>;
}) {
  const { t } = useLingui();
  const { chapters, chapterId, projectId, configuration, narrator } = workspace;
  const at = chapters.findIndex((c) => c.id === chapterId);
  const remaining = at < 0 ? 0 : chapters.length - at;
  const [count, setCount] = useState(String(Math.min(3, remaining)));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = batch?.status === "running";
  const resumable = batch && !running && batch.ready < batch.total;
  if (!running && !resumable && remaining < 2) return null;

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
  const validSize = Number.isInteger(size) && size >= 2 && size <= remaining;
  return (
    <footer className="grid gap-2 border-t px-3.5 py-2.5">
      {running && (
        <Button
          size="xs"
          variant="outline"
          className="justify-self-end"
          disabled={busy}
          onClick={() =>
            void submit(() => commands.listeningBatchStop(projectId, batch.id))
          }
        >
          <Trans>停止生成</Trans>
        </Button>
      )}
      {resumable && (
        <Button
          size="xs"
          variant="outline"
          className="justify-self-end"
          disabled={busy}
          onClick={() =>
            void submit(() =>
              commands.listeningBatchResume(projectId, batch.id, configuration),
            )
          }
        >
          <Trans>继续制作</Trans>
        </Button>
      )}
      {!running && remaining >= 2 && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validSize) return;
            void submit(() =>
              startListeningRange({
                projectId,
                firstChapterId: chapterId,
                count: size,
                configuration,
                narrator,
              }),
            );
          }}
        >
          <span
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            title={chapters[at].title}
          >{t`从「${chapters[at].title}」起`}</span>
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
            disabled={busy || !validSize}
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

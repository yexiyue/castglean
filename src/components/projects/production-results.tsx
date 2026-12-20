import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { AppState } from "@/components/app-state";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  HeadphonesIcon,
} from "@/components/icons";
import { GenerationMeter } from "@/components/projects/generation-meter";
import { Button, PlainButton } from "@/components/ui/button";
import { useRecentProduction } from "@/hooks/use-recent-production";
import type {
  Chapter_Serialize as Chapter,
  LocalProjectSnapshot_Serialize as Project,
  ChapterAudioRunView_Serialize as Run,
} from "@/lib/bindings";
import { chapterAudioActive, chapterVersionTime } from "@/lib/chapter-audio";
import { formatClock } from "@/lib/chapter-playback";

function ProductionStatus({ run }: { run: Run }) {
  const { t } = useLingui();
  if (chapterAudioActive(run.status))
    return <GenerationMeter run={run} elsewhere />;
  if (run.status === "failed")
    return (
      <span className="text-destructive">
        <Trans>制作失败</Trans>
      </span>
    );
  if (run.status === "cancelled")
    return (
      <span>
        <Trans>已停止</Trans>
      </span>
    );
  if (run.status === "interrupted")
    return (
      <span>
        <Trans>已中断</Trans>
      </span>
    );
  const roles = {
    adopted: t`当前版本`,
    pending: t`待采用`,
    rejected: t`未采用`,
    none: t`已完成`,
  };
  return <span>{roles[run.adoption]}</span>;
}

function RecentProduction({
  project,
  onOpen,
}: {
  project: Project;
  onOpen: (chapter: Chapter) => void;
}) {
  const { t, i18n } = useLingui();
  const { runs, failed, refresh } = useRecentProduction(project.id);
  const retry = (
    <Button size="sm" variant="outline" onClick={refresh}>
      <Trans>重新读取</Trans>
    </Button>
  );
  if (failed && !runs?.length)
    return (
      <AppState kind="error" title={t`无法读取制作记录`} actions={retry} />
    );
  if (!runs) return <AppState kind="loading" title={t`正在读取制作记录…`} />;
  if (!runs.length)
    return (
      <AppState
        icon={HeadphonesIcon}
        title={t`还没有制作记录`}
        description={t`在章节制作中开始听，生成的音频会出现在这里。`}
      />
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-4">
      <div className="mx-auto w-full max-w-3xl">
        {failed && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span role="alert">
              <Trans>刷新失败，当前显示上次读取的记录。</Trans>
            </span>
            {retry}
          </div>
        )}
        <ul className="-mx-2 divide-y">
          {runs.map((run) => {
            const chapter = project.chapters.find(
              (c) => c.id === run.chapterId,
            );
            const title = chapter?.title ?? run.chapterTitle;
            const time = chapterVersionTime(run.createdAt, i18n.locale);
            const duration =
              run.finalDurationMs && run.finalDurationMs > 0
                ? formatClock(run.finalDurationMs / 1000)
                : null;
            const meta = [
              run.mode === "narrator" ? t`旁白` : t`多角色`,
              time,
              duration,
            ]
              .filter(Boolean)
              .join(" · ");
            const content = (
              <>
                <div className="min-w-0 flex-1">
                  <div
                    className="line-clamp-2 font-medium wrap-anywhere"
                    title={title}
                  >
                    {title}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                    {meta}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">
                  <ProductionStatus run={run} />
                  {!chapter && (
                    <span>
                      <Trans>章节已移除</Trans>
                    </span>
                  )}
                </div>
              </>
            );
            return (
              <li key={run.id}>
                {chapter ? (
                  <PlainButton
                    type="button"
                    className="flex w-full items-center gap-3 rounded-md px-2 py-3 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onOpen(chapter)}
                  >
                    <span className="sr-only">
                      <Trans>打开章节</Trans>
                    </span>
                    {content}
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  </PlainButton>
                ) : (
                  <div className="flex items-center gap-3 px-2 py-3 text-sm">
                    {content}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

export function ProductionResults({
  project,
  example,
  onReturn,
  onOpen,
}: {
  project: Project;
  example: boolean;
  onReturn: () => void;
  onOpen: (chapter: Chapter) => void;
}) {
  const { t } = useLingui();
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header data-slot="page-heading" className="shrink-0 border-b px-5">
        <div className="mx-auto flex min-h-12 w-full max-w-3xl flex-wrap items-center justify-between gap-2 py-2">
          <h1 className="text-sm font-semibold">
            <Trans>最近制作</Trans>
          </h1>
          <Button size="sm" variant="ghost" onClick={onReturn}>
            <ArrowLeftIcon aria-hidden />
            <Trans>返回章节制作</Trans>
          </Button>
        </div>
      </header>
      {example ? (
        <AppState
          icon={HeadphonesIcon}
          title={t`示例不含音频`}
          description={t`导入小说后即可生成音频并试听。`}
        />
      ) : isTauri() ? (
        <RecentProduction key={project.id} project={project} onOpen={onOpen} />
      ) : (
        <AppState kind="unavailable" title={t`在桌面应用中查看制作记录`} />
      )}
    </main>
  );
}

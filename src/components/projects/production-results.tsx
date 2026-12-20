import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  HeadphonesIcon,
} from "@/components/icons";
import { ChapterWavExport } from "@/components/projects/chapter-wav-export";
import { GenerationMeter } from "@/components/projects/generation-meter";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { useChapterWavExport } from "@/hooks/use-chapter-wav-export";
import { useProductionRuns } from "@/hooks/use-production-runs";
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

function ProductionList({
  project,
  onOpen,
  selected,
  wav,
}: {
  project: Project;
  onOpen: (chapter: Chapter) => void;
  selected: Chapter | null;
  wav: ReturnType<typeof useChapterWavExport>;
}) {
  const { t, i18n } = useLingui();
  const { runs, failed, refresh } = useProductionRuns(project.id, selected?.id);
  const active = wav.job?.status === "running" ? wav.job : null;
  // Filtering or new tasks can move the active export out of the five recent rows.
  const outside = active &&
    (runs || failed) &&
    !runs?.some(
      (run) =>
        run.id === active.runId &&
        run.adoption === "adopted" &&
        project.chapters.some((chapter) => chapter.id === run.chapterId),
    ) && (
      <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-2 px-2 py-3 text-sm">
        <span className="truncate">
          <Trans>正在导出 {active.filename}</Trans>
        </span>
        <ChapterWavExport runId={active.runId} wav={wav} />
      </div>
    );
  const retry = (
    <Button size="sm" variant="outline" onClick={refresh}>
      <Trans>重新读取</Trans>
    </Button>
  );
  if (failed && !runs?.length)
    return (
      <>
        {outside}
        <AppState kind="error" title={t`无法读取制作记录`} actions={retry} />
      </>
    );
  if (!runs) return <AppState kind="loading" title={t`正在读取制作记录…`} />;
  if (!runs.length && selected)
    return (
      <>
        {outside}
        <AppState
          icon={HeadphonesIcon}
          title={t`本章还没有可导出的录音`}
          description={t`请先在章节制作中完成录音并确认采用。`}
          actions={
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpen(selected)}
            >
              <Trans>打开章节</Trans>
            </Button>
          }
        />
      </>
    );
  if (!runs.length)
    return (
      <>
        {outside}
        <AppState
          icon={HeadphonesIcon}
          title={t`还没有制作记录`}
          description={t`在章节制作中开始听，生成的音频会出现在这里。`}
        />
      </>
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-4">
      <div className="mx-auto w-full max-w-3xl">
        {outside}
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
            const exportable =
              chapter &&
              run.status === "succeeded" &&
              run.adoption === "adopted";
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
                  <div className="flex items-center gap-1">
                    <span
                      className="line-clamp-2 min-w-0 font-medium wrap-anywhere"
                      title={title}
                    >
                      {title}
                    </span>
                    {chapter && (
                      <ChevronRightIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
                    {exportable && (
                      <span className="ml-1 shrink-0 text-xs text-muted-foreground">
                        <ProductionStatus run={run} />
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                    {meta}
                  </div>
                </div>
                {!exportable && (
                  <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">
                    <ProductionStatus run={run} />
                    {!chapter && (
                      <span>
                        <Trans>章节已移除</Trans>
                      </span>
                    )}
                  </div>
                )}
              </>
            );
            return (
              <li
                key={run.id}
                className="flex min-w-0 items-center gap-2 @max-[28rem]/results:flex-col @max-[28rem]/results:items-stretch @max-[28rem]/results:gap-0"
              >
                {chapter ? (
                  <PlainButton
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-3 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onOpen(chapter)}
                  >
                    <span className="sr-only">
                      <Trans>打开章节</Trans>
                    </span>
                    {content}
                  </PlainButton>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-3 px-2 py-3 text-sm">
                    {content}
                  </div>
                )}
                {exportable && <ChapterWavExport runId={run.id} wav={wav} />}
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
  const [id, setId] = useState<string | null>(null);
  const wav = useChapterWavExport(project.id);
  const selected =
    project.chapters.find((chapter) => chapter.id === id) ?? null;
  return (
    <main className="@container/results flex min-h-0 flex-1 flex-col">
      <header data-slot="page-heading" className="shrink-0 border-b px-5">
        <div className="mx-auto flex min-h-12 w-full max-w-3xl flex-wrap items-center justify-between gap-2 py-2">
          <h1 className="mr-auto text-sm font-semibold">
            {selected ? <Trans>本章成品</Trans> : <Trans>最近制作</Trans>}
          </h1>
          {!example && isTauri() && project.chapters.length > 0 && (
            <Combobox
              items={project.chapters}
              limit={60}
              value={selected}
              onValueChange={(chapter) => setId(chapter?.id ?? null)}
              itemToStringLabel={(chapter) => chapter.title}
              isItemEqualToValue={(a, b) => a.id === b.id}
            >
              <ComboboxInput
                className="h-8 w-48 max-w-full @max-[34rem]/results:order-last @max-[34rem]/results:w-full"
                aria-label={t`查找章节`}
                placeholder={t`查找章节`}
                showClear={!!selected}
              />
              <ComboboxContent>
                <ComboboxEmpty>
                  <Trans>没有匹配的章节</Trans>
                </ComboboxEmpty>
                <ComboboxList>
                  {(chapter: Chapter) => (
                    <ComboboxItem key={chapter.id} value={chapter}>
                      <span className="line-clamp-2 wrap-anywhere">
                        {chapter.title}
                      </span>
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          )}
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
        <ProductionList
          key={`${project.id}/${selected?.id ?? ""}`}
          project={project}
          selected={selected}
          wav={wav}
          onOpen={onOpen}
        />
      ) : (
        <AppState kind="unavailable" title={t`在桌面应用中查看制作记录`} />
      )}
    </main>
  );
}

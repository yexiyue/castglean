import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { ChevronRightIcon, HeadphonesIcon } from "@/components/icons";
import { ChapterWavExport } from "@/components/projects/chapter-wav-export";
import { GenerationMeter } from "@/components/projects/generation-meter";
import {
  ListPage,
  ListRefreshError,
  ListResults,
  ListSkeletonRows,
  ListTable,
  openFromRow,
} from "@/components/resource-list";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  StatusIndicator,
  type StatusTone,
} from "@/components/ui/status-indicator";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
      <StatusIndicator tone="error">
        <Trans>制作失败</Trans>
      </StatusIndicator>
    );
  if (run.status === "cancelled")
    return (
      <StatusIndicator tone="stopped">
        <Trans>已停止</Trans>
      </StatusIndicator>
    );
  if (run.status === "interrupted")
    return (
      <StatusIndicator tone="warning">
        <Trans>已中断</Trans>
      </StatusIndicator>
    );
  const roles: Record<Run["adoption"], { tone: StatusTone; label: string }> = {
    adopted: { tone: "success", label: t`当前版本` },
    pending: { tone: "pending", label: t`待采用` },
    rejected: { tone: "idle", label: t`未采用` },
    none: { tone: "success", label: t`已完成` },
  };
  const current = roles[run.adoption];
  return <StatusIndicator tone={current.tone}>{current.label}</StatusIndicator>;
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
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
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
  const tableLabel = selected ? t`本章成品` : t`最近制作`;
  const tableHeader = (
    <TableHeader sticky>
      <TableRow>
        <TableHead className="w-full @min-[640px]:w-[42%] @min-[760px]:w-[38%] @min-[880px]:w-[34%]">
          <Trans>章节</Trans>
        </TableHead>
        <TableHead className="hidden @min-[640px]:table-cell @min-[640px]:w-[14%] @min-[760px]:w-[13%] @min-[880px]:w-[11%]">
          <Trans>方式</Trans>
        </TableHead>
        <TableHead className="hidden @min-[760px]:table-cell @min-[760px]:w-[11%] @min-[880px]:w-[10%]">
          <Trans>时长</Trans>
        </TableHead>
        <TableHead className="hidden @min-[880px]:table-cell @min-[880px]:w-[17%]">
          <Trans>时间</Trans>
        </TableHead>
        <TableHead className="@min-[640px]:w-[20%] @min-[760px]:w-[18%] @min-[880px]:w-[14%]">
          <Trans>状态</Trans>
        </TableHead>
        <TableHead
          alignText="end"
          className="@min-[640px]:w-[24%] @min-[760px]:w-[20%] @min-[880px]:w-[14%]"
        >
          <Trans>操作</Trans>
        </TableHead>
        <TableHead width="icon" className="hidden @min-[640px]:table-cell" />
      </TableRow>
    </TableHeader>
  );

  if (failed && !runs?.length) {
    return (
      <>
        {outside}
        <ListResults>
          <AppState kind="error" title={t`无法读取制作记录`} actions={retry} />
        </ListResults>
      </>
    );
  }
  if (!runs) {
    return (
      <>
        {outside}
        <ListResults loadingLabel={t`正在读取制作记录…`}>
          <ListTable label={tableLabel}>
            {tableHeader}
            <TableBody>
              <ListSkeletonRows>
                <TableCell>
                  <Skeleton className="h-4 w-48 max-w-full" />
                </TableCell>
                <TableCell className="hidden @min-[640px]:table-cell">
                  <Skeleton className="h-4 w-12" />
                </TableCell>
                <TableCell className="hidden @min-[760px]:table-cell">
                  <Skeleton className="h-4 w-12" />
                </TableCell>
                <TableCell className="hidden @min-[880px]:table-cell">
                  <Skeleton className="h-4 w-24" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-16" />
                </TableCell>
                <TableCell>
                  <Skeleton className="ml-auto h-7 w-20" />
                </TableCell>
                <TableCell
                  width="icon"
                  className="hidden @min-[640px]:table-cell"
                />
              </ListSkeletonRows>
            </TableBody>
          </ListTable>
        </ListResults>
      </>
    );
  }
  if (!runs.length && selected) {
    return (
      <>
        {outside}
        <ListResults>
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
        </ListResults>
      </>
    );
  }
  if (!runs.length) {
    const firstChapter = project.chapters[0];
    return (
      <>
        {outside}
        <ListResults>
          <AppState
            icon={HeadphonesIcon}
            title={t`还没有制作记录`}
            description={t`在章节制作中开始听，生成的音频会出现在这里。`}
            actions={
              firstChapter ? (
                <Button
                  size="sm"
                  onClick={() => onOpen(firstChapter)}
                >
                  <Trans>前往章节开始制作</Trans>
                </Button>
              ) : undefined
            }
          />
        </ListResults>
      </>
    );
  }
  return (
    <>
      {outside}
      {failed && (
        <ListRefreshError
          message={<Trans>刷新失败，当前显示上次读取的记录。</Trans>}
          action={retry}
        />
      )}
      <ListResults scroll={false}>
        <ListTable label={tableLabel} scrollKey={selected?.id ?? "recent"}>
          {tableHeader}
          <TableBody>
            {runs.map((run) => {
              const chapter = project.chapters.find(
                (c) => c.id === run.chapterId,
              );
              const title = chapter?.title ?? run.chapterTitle;
              const exportable =
                chapter &&
                run.status === "succeeded" &&
                run.adoption === "adopted";
              const modeLabel = run.mode === "narrator" ? t`旁白` : t`多角色`;
              const time = chapterVersionTime(run.createdAt, i18n.locale);
              const duration =
                run.finalDurationMs && run.finalDurationMs > 0
                  ? formatClock(run.finalDurationMs / 1000)
                  : null;
              const compactMeta = [modeLabel, time, duration]
                .filter(Boolean)
                .join(" · ");
              return (
                <TableRow
                  key={run.id}
                  interactive={!!chapter}
                  onClick={
                    chapter
                      ? (event) => openFromRow(event, () => onOpen(chapter))
                      : undefined
                  }
                >
                  <TableCell className="whitespace-normal">
                    <div className="min-w-0">
                      {chapter ? (
                        <PlainButton
                          type="button"
                          className="line-clamp-2 max-w-full rounded-sm text-left font-medium wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          title={title}
                          onClick={() => onOpen(chapter)}
                        >
                          <span className="sr-only">
                            <Trans>打开章节</Trans>
                          </span>
                          {title}
                        </PlainButton>
                      ) : (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            className="line-clamp-2 font-medium wrap-anywhere"
                            title={title}
                          >
                            {title}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            <Trans>章节已移除</Trans>
                          </span>
                        </div>
                      )}
                      <div className="mt-0.5 text-xs text-muted-foreground tabular-nums @min-[640px]:hidden">
                        {compactMeta}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell
                    tone="muted"
                    className="hidden @min-[640px]:table-cell"
                  >
                    {modeLabel}
                  </TableCell>
                  <TableCell
                    tone="muted"
                    numeric
                    className="hidden @min-[760px]:table-cell"
                  >
                    {duration ?? "—"}
                  </TableCell>
                  <TableCell
                    tone="muted"
                    numeric
                    className="hidden @min-[880px]:table-cell"
                  >
                    {time}
                  </TableCell>
                  <TableCell tone="muted">
                    <ProductionStatus run={run} />
                  </TableCell>
                  <TableCell alignText="end" overlap>
                    {exportable ? (
                      <ChapterWavExport runId={run.id} wav={wav} />
                    ) : null}
                  </TableCell>
                  <TableCell
                    width="icon"
                    tone="muted"
                    className="hidden @min-[640px]:table-cell"
                  >
                    {chapter ? (
                      <ChevronRightIcon aria-hidden="true" className="size-4" />
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </ListTable>
      </ListResults>
    </>
  );
}

export function ProductionResults({
  project,
  example,
  onOpen,
}: {
  project: Project;
  example: boolean;
  onOpen: (chapter: Chapter) => void;
}) {
  const { t } = useLingui();
  const [id, setId] = useState<string | null>(null);
  const wav = useChapterWavExport(project.id);
  const selected =
    project.chapters.find((chapter) => chapter.id === id) ?? null;
  const canFilter = !example && isTauri() && project.chapters.length > 0;
  return (
    <main className="@container/results flex min-h-0 flex-1 flex-col">
      <header
        data-slot="page-heading"
        className="sticky top-0 z-10 flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-card px-5 py-2"
      >
        <h1 className="min-w-0 text-sm font-semibold">
          {selected ? <Trans>本章成品</Trans> : <Trans>最近制作</Trans>}
        </h1>
        {canFilter && (
          <Combobox
            items={project.chapters}
            limit={60}
            value={selected}
            onValueChange={(chapter) => setId(chapter?.id ?? null)}
            itemToStringLabel={(chapter) => chapter.title}
            isItemEqualToValue={(a, b) => a.id === b.id}
          >
            <ComboboxInput
              className="h-8 w-64 max-w-full @max-[32rem]/results:w-full"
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
      </header>
      {example ? (
        <ListPage>
          <ListResults>
            <AppState
              icon={HeadphonesIcon}
              title={t`示例不含音频`}
              description={t`导入小说后即可生成音频并试听。`}
            />
          </ListResults>
        </ListPage>
      ) : isTauri() ? (
        <ListPage>
          <ProductionList
            key={`${project.id}/${selected?.id ?? ""}`}
            project={project}
            selected={selected}
            wav={wav}
            onOpen={onOpen}
          />
        </ListPage>
      ) : (
        <ListPage>
          <ListResults>
            <AppState kind="unavailable" title={t`在桌面应用中查看制作记录`} />
          </ListResults>
        </ListPage>
      )}
    </main>
  );
}

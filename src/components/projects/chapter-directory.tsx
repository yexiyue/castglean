import { Trans, useLingui } from "@lingui/react/macro";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "@/components/app-state";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  EllipsisIcon,
  FileSplitIcon,
  PencilIcon,
  PlayIcon,
  VolumeIcon,
} from "@/components/icons";
import { ProjectSearch } from "@/components/projects/project-search";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useWorkspaceChrome } from "@/components/workspace-chrome";
import type {
  Chapter_Serialize,
  ListeningBatch_Serialize,
  LocalProjectSnapshot_Serialize,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { listeningStage } from "@/lib/listening-status";
import { chapterLineIndex } from "@/lib/projects/chapter-reading";
import { cn } from "@/lib/utils";
import {
  type ChapterGrouping,
  defaultChapterGrouping,
  directoryEntries,
} from "./chapter-directory-groups";
import { ChapterDirectoryOptions } from "./chapter-directory-options";

type Row = {
  key: string;
  title: string;
  level: number;
  position: number;
  size: number;
  parent?: string;
  chapter?: Chapter_Serialize;
  ordinal?: number;
};
const ROW_HEIGHT = 36;
const ISSUE_ROW_HEIGHT = 56;

export function ChapterDirectory({
  project,
  onLocate,
  onSelect,
  onEdit,
  onCheckStructure,
  editDisabled,
  feedback,
  selectedId,
  playback,
  review,
}: {
  project: LocalProjectSnapshot_Serialize;
  onLocate: (source: string, line: number) => void;
  onSelect: (chapter: Chapter_Serialize) => void;
  onEdit?: (chapter: Chapter_Serialize) => void;
  onCheckStructure?: (returnFocusTo?: HTMLElement) => void;
  editDisabled?: boolean;
  feedback?: React.ReactNode;
  selectedId?: string;
  playback?: {
    playingChapterId?: string;
    playbackFailed?: boolean;
    batch?: ListeningBatch_Serialize | null;
    rowError?: { id: string; message: string } | null;
    onPlayChapter: (chapterId: string) => void;
  };
  review?: {
    issues: {
      id: string;
      sourceId: string;
      line?: number;
      detail?: string;
      title: string;
      chapterTitle: string;
      filename: string;
    }[];
    description: string;
    emptyTitle: string;
    emptyDescription: string;
    onSelect: (id: string) => void;
    onLoadMore?: () => void;
    onRetry?: () => void;
    hasMore?: boolean;
    total?: number;
    failed?: boolean;
  };
}) {
  const { t, i18n } = useLingui();
  const id = useId();
  const chrome = useWorkspaceChrome();
  const batchStages = useMemo(() => {
    const map = new Map<string, ListeningBatch_Serialize["chapters"][number]>();
    if (!playback?.batch) return map;
    for (const item of playback.batch.chapters) {
      if (item.stage === "completed" || item.stage === "reused") continue;
      map.set(item.chapterId, item);
    }
    return map;
  }, [playback?.batch]);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [issueTop, setIssueTop] = useState(0);
  const [issueHeight, setIssueHeight] = useState(0);
  const [issueFilter, setIssueFilter] = useState<string>("all");
  const [issueViewportEl, setIssueViewportEl] = useState<HTMLDivElement | null>(
    null,
  );
  const issuesTrigger = useRef<HTMLButtonElement>(null);
  const openingStructureFromIssues = useRef(false);
  const revealChapter = useRef<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [active, setActive] = useState("");
  const [selected, setSelected] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const viewport = useRef<HTMLDivElement>(null);
  const [grouping, setGrouping] = useWorkspaceState(
    project.id,
    "chapterDirectoryGrouping",
    defaultChapterGrouping,
  );
  const groupSize = grouping.enabled ? grouping.size : undefined;
  const entries = useMemo(
    () =>
      directoryEntries(
        project.chapters,
        project.volumes,
        project.chapterNumbers ?? {},
        groupSize,
      ),
    [project.chapters, project.volumes, project.chapterNumbers, groupSize],
  );
  const rows = useMemo(() => {
    const result: Row[] = [];
    for (const [index, entry] of entries.entries()) {
      if ("chapter" in entry) {
        result.push({
          ...entry,
          key: entry.chapter.id,
          title: entry.chapter.title,
          level: 1,
          position: index + 1,
          size: entries.length,
        });
        continue;
      }
      const { key, label, children } = entry;
      let title: string;
      if (typeof label === "string") title = label;
      else {
        const { firstChapter, lastChapter } = label;
        title =
          firstChapter === lastChapter
            ? t({
                comment:
                  "Collapsible directory group covering one printed chapter number.",
                message: `第 ${firstChapter} 章`,
              })
            : t({
                comment:
                  "Collapsible directory group labeled with inclusive chapter-number bounds.",
                message: `第 ${firstChapter}–${lastChapter} 章`,
              });
      }
      result.push({
        key,
        title,
        level: 1,
        position: index + 1,
        size: entries.length,
      });
      if (!collapsed.has(key))
        children.forEach((row, childIndex) => {
          result.push({
            ...row,
            key: row.chapter.id,
            title: row.chapter.title,
            parent: key,
            level: 2,
            position: childIndex + 1,
            size: children.length,
          });
        });
    }
    return result;
  }, [entries, collapsed, t]);
  const activeIndex = Math.max(
    0,
    rows.findIndex((row) => row.key === active),
  );
  const activeRow = rows[activeIndex];
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scrollToIndex = useCallback((index: number) => {
    const element = viewport.current;
    if (!element) return;
    const top = index * ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight)
      element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
  }, []);
  function toggle(row: Row) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      return next;
    });
  }
  function activate(row: Row) {
    setActive(row.key);
    if (row.chapter) {
      setSelected(row.key);
      onSelect(row.chapter);
    } else toggle(row);
  }
  const issueCount =
    review?.total ?? review?.issues.length ?? project.issues.length;
  function locateIssue(issue: {
    sourceId: string;
    line: number;
    kind: string;
  }) {
    if (review) review.onSelect(issue.kind);
    else onLocate(issue.sourceId, issue.line);
  }
  const issueRows = useMemo(() => {
    const sourceOrder = new Map(
      project.sources.map((source, index) => [source.id, index]),
    );
    const unsorted = review
      ? review.issues.map((item, order) => ({
          order,
          issue: {
            sourceId: item.sourceId,
            line: item.line ?? 0,
            hasLine: item.line !== undefined,
            kind: item.id,
          },
          kind: item.title,
          chapterTitle: item.chapterTitle,
          filename: item.filename,
          detail: item.detail,
        }))
      : (() => {
          const chapterAtLine = chapterLineIndex(project.chapters);
          const filenames = new Map(
            project.sources.map((source) => [source.id, source.filename]),
          );
          return project.issues.map((issue, order) => {
            const chapterTitle =
              chapterAtLine(issue.sourceId, issue.line)?.title ?? "";
            const filename = filenames.get(issue.sourceId) ?? "";
            const kind =
              issue.kind === "duplicate_heading"
                ? t`标题重复`
                : issue.kind === "short_chapter"
                  ? t`章节过短`
                  : issue.kind === "long_chapter"
                    ? t`章节过长`
                    : issue.kind === "numbering_gap"
                      ? t`章节编号跳变`
                      : t`未识别到标题`;
            return {
              order,
              issue: { ...issue, hasLine: true },
              kind,
              chapterTitle,
              filename,
              detail: undefined as string | undefined,
            };
          });
        })();
    return [...unsorted].sort((a, b) => {
      if (a.issue.hasLine !== b.issue.hasLine) {
        return a.issue.hasLine ? -1 : 1;
      }
      if (a.issue.hasLine && b.issue.hasLine) {
        const sourceDiff =
          (sourceOrder.get(a.issue.sourceId) ?? 0) -
          (sourceOrder.get(b.issue.sourceId) ?? 0);
        if (sourceDiff !== 0) return sourceDiff;
        if (a.issue.line !== b.issue.line) return a.issue.line - b.issue.line;
      }
      return a.order - b.order;
    });
  }, [project.chapters, project.sources, project.issues, review, t]);
  const issueKindCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of issueRows) {
      counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count);
  }, [issueRows]);
  const activeIssueFilter = issueKindCounts.some(
    (item) => item.kind === issueFilter,
  )
    ? issueFilter
    : "all";
  const filteredIssueRows = useMemo(
    () =>
      activeIssueFilter === "all"
        ? issueRows
        : issueRows.filter((row) => row.kind === activeIssueFilter),
    [issueRows, activeIssueFilter],
  );
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 5);
  const end = Math.min(
    rows.length,
    Math.ceil((scrollTop + height) / ROW_HEIGHT) + 5,
  );
  const indices = Array.from(
    { length: Math.max(0, end - start) },
    (_, i) => i + start,
  );
  if (activeRow && activeIndex < start) indices.unshift(activeIndex);
  else if (activeRow && activeIndex >= end) indices.push(activeIndex);
  const visibleIssueHeight = Math.max(issueHeight, 480);
  const firstIssue = Math.max(0, Math.floor(issueTop / ISSUE_ROW_HEIGHT) - 5);
  const lastIssue =
    Math.ceil((issueTop + visibleIssueHeight) / ISSUE_ROW_HEIGHT) + 8;

  useLayoutEffect(() => {
    if (revealChapter.current !== active || !activeRow?.chapter) return;
    revealChapter.current = null;
    scrollToIndex(activeIndex);
  }, [active, activeIndex, activeRow, scrollToIndex]);

  useEffect(() => {
    if (!issueViewportEl) return;
    const measure = () => setIssueHeight(issueViewportEl.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(issueViewportEl);
    return () => observer.disconnect();
  }, [issueViewportEl]);

  function revealDirectoryChapter(chapterId: string, resetRanges = false) {
    const group = entries.find(
      (entry) =>
        "children" in entry &&
        entry.children.some(({ chapter }) => chapter.id === chapterId),
    );
    revealChapter.current = chapterId;
    setCollapsed((previous) => {
      const next = new Set(
        resetRanges
          ? [...previous].filter((key) => !key.startsWith("range:"))
          : previous,
      );
      if (group && "key" in group) next.delete(group.key);
      return next;
    });
    setActive(chapterId);
  }

  function changeGrouping(next: ChapterGrouping) {
    const nextSize = next.enabled ? next.size : undefined;
    if (nextSize !== groupSize) {
      const anchor =
        activeRow?.key === active && activeRow.chapter
          ? active
          : (selectedId ?? selected);
      revealDirectoryChapter(anchor, true);
    }
    setGrouping(next);
  }

  function selectSearchChapter(chapter: Chapter_Serialize) {
    revealDirectoryChapter(chapter.id);
    setSelected(chapter.id);
    onSelect(chapter);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        data-slot="directory-toolbar"
        className="flex h-12 shrink-0 items-center gap-1 border-b px-2"
      >
        <div className="min-w-0 flex-1">{chrome?.projectSwitcher}</div>
        <ProjectSearch
          chapters={project.chapters}
          onChapter={selectSearchChapter}
        />
        <ChapterDirectoryOptions
          grouping={grouping}
          onChange={changeGrouping}
          onCheckStructure={onCheckStructure}
        />
        <Dialog
          open={issuesOpen}
          onOpenChange={(open) => {
            setIssuesOpen(open);
            if (open) {
              setIssueTop(0);
              setIssueFilter("all");
              openingStructureFromIssues.current = false;
            }
          }}
        >
          <DialogTrigger
            render={
              <Button
                ref={issuesTrigger}
                variant="ghost"
                size={issueCount > 0 ? "sm" : "icon-sm"}
                className={cn(
                  issueCount > 0 &&
                    "h-7 gap-1 px-1.5 text-muted-foreground hover:text-foreground",
                )}
              />
            }
            aria-label={t`待检查`}
            title={issueCount > 0 ? `${t`待检查`} · ${issueCount}` : t`待检查`}
          >
            <CircleAlertIcon className="size-4 shrink-0" />
            {issueCount > 0 && (
              <span aria-hidden className="text-xs font-medium tabular-nums">
                {issueCount > 99 ? "99+" : issueCount}
              </span>
            )}
          </DialogTrigger>
          <DialogContent
            scrollable="standard"
            finalFocus={() => !openingStructureFromIssues.current}
          >
            <DialogHeader>
              <DialogTitle id={`${id}-issues-title`}>
                <Trans>待检查</Trans> ·{" "}
                <span className="tabular-nums">{issueCount}</span>
              </DialogTitle>
            </DialogHeader>
            {issueKindCounts.length > 1 && (
              <ToggleGroup
                data-slot="chapter-issues-filter"
                aria-labelledby={`${id}-issues-title`}
                value={[activeIssueFilter]}
                spacing={1}
                size="sm"
                className="w-full shrink-0 flex-wrap rounded-none border-b px-5 py-2.5"
                onValueChange={([filter]) => {
                  if (!filter) return;
                  setIssueFilter(filter);
                  setIssueTop(0);
                  if (issueViewportEl) issueViewportEl.scrollTop = 0;
                }}
              >
                {[
                  { kind: "all", count: issueRows.length },
                  ...issueKindCounts,
                ].map(({ kind, count }) => (
                  <ToggleGroupItem
                    key={kind}
                    value={kind}
                    className="h-6 gap-1 px-2 text-xs"
                  >
                    {kind === "all" ? <Trans>全部</Trans> : kind}
                    <span className="text-muted-foreground tabular-nums">
                      {count}
                    </span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
            <div className="flex min-h-0 flex-1 flex-col px-5 py-3">
              {review?.description && (
                <DialogDescription className="mb-2 text-xs">
                  {review.description}
                </DialogDescription>
              )}
              {filteredIssueRows.length === 0 ? (
                <AppState
                  compact
                  kind={review?.failed ? "error" : "empty"}
                  icon={review?.failed ? CircleAlertIcon : CircleCheckIcon}
                  title={review?.emptyTitle ?? t`暂无本地检查项`}
                  description={review?.emptyDescription}
                />
              ) : (
                <div
                  ref={setIssueViewportEl}
                  data-slot="chapter-issues-scroll"
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
                  onScroll={(event) => {
                    const element = event.currentTarget;
                    setIssueTop(element.scrollTop);
                    if (
                      review?.hasMore &&
                      element.scrollHeight -
                        element.scrollTop -
                        element.clientHeight <
                        400
                    )
                      review.onLoadMore?.();
                  }}
                >
                  <div
                    className="relative"
                    style={{
                      height: filteredIssueRows.length * ISSUE_ROW_HEIGHT,
                    }}
                  >
                    {filteredIssueRows
                      .slice(firstIssue, lastIssue)
                      .map(
                        (
                          { issue, kind, chapterTitle, filename, detail },
                          offset,
                        ) => {
                          const showFilename =
                            project.sources.length > 1 && Boolean(filename);
                          const secondaryParts = [
                            detail && detail !== chapterTitle
                              ? detail
                              : undefined,
                            issue.hasLine
                              ? t`第 ${issue.line + 1} 行`
                              : undefined,
                            showFilename ? filename : undefined,
                          ].filter(Boolean);
                          const primaryText = chapterTitle || kind;
                          const showKindTag =
                            Boolean(chapterTitle) && secondaryParts.length > 0;
                          const secondaryText =
                            secondaryParts.length > 0
                              ? secondaryParts.join(" · ")
                              : kind;
                          return (
                            <PlainButton
                              type="button"
                              key={`${issue.sourceId}-${issue.line}-${issue.kind}`}
                              style={{
                                top:
                                  (firstIssue + offset) * ISSUE_ROW_HEIGHT + 2,
                                height: ISSUE_ROW_HEIGHT - 4,
                              }}
                              className="absolute inset-x-0 flex flex-col justify-center gap-0.5 rounded-lg px-3 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              title={[kind, chapterTitle, filename]
                                .filter(Boolean)
                                .join(" · ")}
                              onClick={() => {
                                setIssuesOpen(false);
                                locateIssue(issue);
                              }}
                            >
                              <span className="flex w-full items-center justify-between gap-2">
                                <span className="min-w-0 truncate font-medium text-foreground">
                                  {primaryText}
                                </span>
                                {showKindTag && (
                                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                                    {kind}
                                  </span>
                                )}
                              </span>
                              <span className="w-full truncate text-xs text-muted-foreground tabular-nums">
                                {secondaryText}
                              </span>
                            </PlainButton>
                          );
                        },
                      )}
                  </div>
                </div>
              )}
            </div>
            {(review?.failed || review?.hasMore || onCheckStructure) && (
              <DialogFooter>
                {onCheckStructure && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      openingStructureFromIssues.current = true;
                      setIssuesOpen(false);
                      onCheckStructure(issuesTrigger.current ?? undefined);
                    }}
                  >
                    <FileSplitIcon />
                    <Trans>检查分章</Trans>
                  </Button>
                )}
                {review?.failed && (
                  <Button variant="outline" size="sm" onClick={review.onRetry}>
                    <Trans>重试读取</Trans>
                  </Button>
                )}
                {review?.hasMore && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={review.onLoadMore}
                  >
                    <Trans>读取更多</Trans>
                  </Button>
                )}
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>
      </header>
      {feedback}
      <div
        ref={viewport}
        data-slot="chapter-directory-scroll"
        className="group/directory min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        role="tree"
        aria-label={t`章节树`}
        tabIndex={0}
        aria-activedescendant={activeRow ? `${id}-${activeIndex}` : undefined}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || !activeRow) return;
          let next = activeIndex;
          if (event.key === "ArrowDown")
            next = Math.min(rows.length - 1, next + 1);
          else if (event.key === "ArrowUp") next = Math.max(0, next - 1);
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = rows.length - 1;
          else if (event.key === "ArrowRight") {
            if (!activeRow.chapter && collapsed.has(activeRow.key))
              toggle(activeRow);
            else if (!activeRow.chapter)
              next = Math.min(rows.length - 1, next + 1);
          } else if (event.key === "ArrowLeft") {
            if (!activeRow.chapter && !collapsed.has(activeRow.key))
              toggle(activeRow);
            else if (activeRow.parent)
              next = rows.findIndex((r) => r.key === activeRow.parent);
          } else if (event.key === "Enter" || event.key === " ")
            activate(activeRow);
          else return;
          event.preventDefault();
          setActive(rows[next].key);
          scrollToIndex(next);
        }}
      >
        <div className="relative" style={{ height: rows.length * ROW_HEIGHT }}>
          {indices.map((index) => {
            const row = rows[index];
            const chapter = row.chapter;
            const isSelected = row.key === (selectedId ?? selected);
            const isPlaying =
              Boolean(chapter) && playback?.playingChapterId === chapter?.id;
            const batchItem = chapter ? batchStages.get(chapter.id) : undefined;
            const batchStatus = playback?.batch?.status;
            const batchDotLabel =
              batchItem && batchStatus
                ? listeningStage(batchItem, batchStatus, i18n)
                : undefined;
            const batchDotActive =
              batchStatus === "running" &&
              (batchItem?.stage === "checking" ||
                batchItem?.stage === "analyzing" ||
                batchItem?.stage === "casting" ||
                batchItem?.stage === "generating" ||
                batchItem?.stage === "waiting_for_audio");
            const batchDotQueued =
              batchStatus === "running" && batchItem?.stage === "queued";
            const rowPlayError =
              chapter && playback?.rowError?.id === chapter.id
                ? playback.rowError.message
                : undefined;
            const hasBothActions = Boolean(chapter && playback && onEdit);
            const hasSingleAction = Boolean(chapter && (playback || onEdit));
            return (
              <div
                key={row.key}
                data-slot="chapter-directory-row"
                data-playing={isPlaying ? "true" : undefined}
                className="group/row absolute inset-x-1.5"
                style={{ top: index * ROW_HEIGHT + 2, height: ROW_HEIGHT - 4 }}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  id={`${id}-${index}`}
                  role="treeitem"
                  aria-level={row.level}
                  aria-posinset={row.position}
                  aria-setsize={row.size}
                  aria-selected={isSelected}
                  aria-expanded={
                    row.chapter ? undefined : !collapsed.has(row.key)
                  }
                  title={row.title}
                  style={{
                    paddingLeft: row.level === 2 ? 22 : 8,
                  }}
                  className={cn(
                    "flex size-full cursor-pointer items-center gap-2 rounded-md pr-2 text-left text-sm hover:bg-muted/70",
                    hasSingleAction &&
                      "group-focus-within/row:pr-9 group-hover/row:pr-9",
                    hasBothActions &&
                      "group-focus-within/row:pr-16 group-hover/row:pr-16",
                    (isPlaying || Boolean(batchItem)) && "pr-9",
                    !chapter && "font-medium text-muted-foreground",
                    !isSelected && isPlaying && "bg-playback/8",
                    isSelected &&
                      "bg-accent font-medium text-foreground hover:bg-accent",
                    row.key === activeRow?.key &&
                      "group-focus-visible/directory:ring-1 group-focus-visible/directory:ring-ring group-focus-visible/directory:ring-inset",
                  )}
                  onClick={() => {
                    viewport.current?.focus();
                    activate(row);
                  }}
                >
                  {row.chapter ? (
                    project.chapterNumbers?.[row.chapter.id] !==
                      row.ordinal && (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {row.ordinal}
                      </span>
                    )
                  ) : (
                    <ChevronRightIcon
                      className={cn(
                        "size-4 shrink-0 motion-safe:transition-transform motion-safe:duration-150",
                        !collapsed.has(row.key) && "rotate-90",
                      )}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">{row.title}</span>
                </button>
                {chapter && (playback || onEdit) && (
                  <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
                    {!isPlaying && batchItem && batchDotLabel && (
                      <span
                        data-slot="chapter-batch-dot"
                        data-stage={batchItem.stage}
                        role="img"
                        aria-label={batchDotLabel}
                        title={batchDotLabel}
                        className={cn(
                          "pointer-events-auto mr-1.5 size-2 shrink-0 rounded-full group-focus-within/row:hidden group-hover/row:hidden",
                          batchItem.stage === "failed"
                            ? "bg-destructive"
                            : batchDotActive
                              ? "bg-playback motion-safe:animate-pulse"
                              : batchDotQueued
                                ? "bg-playback/50"
                                : "bg-muted-foreground/55",
                        )}
                      />
                    )}
                    {playback && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        data-action="directory-play-chapter"
                        data-chapter-id={chapter.id}
                        aria-label={
                          isPlaying
                            ? playback.playbackFailed
                              ? t`重试播放 ${chapter.title}`
                              : t`正在播放 ${chapter.title}`
                            : t`播放 ${chapter.title}`
                        }
                        aria-description={rowPlayError}
                        title={
                          rowPlayError ??
                          (isPlaying
                            ? playback.playbackFailed
                              ? t`重试播放`
                              : t`正在播放`
                            : t`播放本章`)
                        }
                        tabIndex={row.key === activeRow?.key ? 0 : -1}
                        className={cn(
                          "pointer-events-auto",
                          isPlaying
                            ? "opacity-100"
                            : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                        )}
                        onClick={(event) => {
                          event.stopPropagation();
                          playback.onPlayChapter(chapter.id);
                        }}
                      >
                        {isPlaying ? (
                          <VolumeIcon
                            aria-hidden
                            className={cn(
                              "size-3.5",
                              playback.playbackFailed
                                ? "text-destructive"
                                : "text-playback",
                            )}
                          />
                        ) : (
                          <PlayIcon
                            aria-hidden
                            className="size-3.5 text-muted-foreground"
                          />
                        )}
                      </Button>
                    )}
                    {onEdit && (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t`编辑章节`}
                              disabled={editDisabled}
                              tabIndex={row.key === activeRow?.key ? 0 : -1}
                              className="pointer-events-auto opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 data-open:opacity-100"
                            />
                          }
                        >
                          <EllipsisIcon />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => onEdit(chapter)}>
                            <PencilIcon />
                            <Trans>编辑章节</Trans>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

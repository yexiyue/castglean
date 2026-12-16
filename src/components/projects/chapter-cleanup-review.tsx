import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Chapter, ChapterCleanupInspection } from "@/lib/bindings";

type ChapterCleanupReviewProps = {
  inspection: ChapterCleanupInspection;
  sources: readonly { id: string; filename: string }[];
  mutating: boolean;
  canCheckWithAi: boolean;
  onConfirm: (excludeIds: string[], restoreIds: string[]) => void;
  onCheckWithAi: () => void;
  onLocate: (chapter: Chapter) => void;
};

type ReviewSection = "candidates" | "duplicates" | "excluded";
type CleanupReason = ChapterCleanupInspection["candidates"][number]["reason"];

const PAGE_SIZE = 25;

export function ChapterCleanupReview({
  inspection,
  sources,
  mutating,
  canCheckWithAi,
  onConfirm,
  onCheckWithAi,
  onLocate,
}: ChapterCleanupReviewProps) {
  const { t } = useLingui();
  const { candidates, duplicateNumbers, excluded } = inspection;
  const [section, setSection] = useState<ReviewSection>(() => {
    if (candidates.length) return "candidates";
    if (duplicateNumbers.length) return "duplicates";
    return "excluded";
  });
  const [excludeIds, setExcludeIds] = useState(
    () => new Set(candidates.map(({ chapter }) => chapter.id)),
  );
  const [restoreIds, setRestoreIds] = useState(() => new Set<string>());
  const selectAllId = useId();
  const filenames = useMemo(
    () => new Map(sources.map(({ id, filename }) => [id, filename])),
    [sources],
  );
  const duplicateRows = useMemo(
    () =>
      duplicateNumbers.flatMap(({ number, chapters }) =>
        chapters.map((chapter, index) => ({
          chapter,
          number,
          first: index === 0,
        })),
      ),
    [duplicateNumbers],
  );

  const restoring = section === "excluded";
  const entries = restoring ? excluded : candidates;
  const selectedIds = restoring ? restoreIds : excludeIds;
  const setSelectedIds = restoring ? setRestoreIds : setExcludeIds;
  const selectedCount = selectedIds.size;
  const allSelected = entries.length > 0 && selectedCount === entries.length;
  const empty = !candidates.length && !duplicateRows.length && !excluded.length;

  function selectChapter(id: string, checked: boolean) {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-5 py-4">
        {empty ? (
          <p className="text-sm text-muted-foreground">
            <Trans>没有发现清理候选或重号，也没有已排除的章节。</Trans>
          </p>
        ) : (
          <Tabs
            value={section}
            onValueChange={(value) => {
              if (
                value === "candidates" ||
                value === "duplicates" ||
                value === "excluded"
              ) {
                setSection(value);
              }
            }}
            className="min-h-0"
          >
            <TabsList
              animateIndicator={false}
              aria-label={t`章节清理结果`}
              className="w-full shrink-0 flex-wrap group-data-horizontal/tabs:h-auto"
            >
              <TabsTrigger
                value="candidates"
                className="min-h-7 text-xs whitespace-normal"
              >
                <Trans comment="清理审阅标签，括号内是宿主建议排除的章节数">
                  建议排除（{candidates.length}）
                </Trans>
              </TabsTrigger>
              <TabsTrigger
                value="duplicates"
                className="min-h-7 text-xs whitespace-normal"
              >
                <Trans comment="清理审阅标签，括号内是重复章号的组数">
                  重号提醒（{duplicateNumbers.length}）
                </Trans>
              </TabsTrigger>
              <TabsTrigger
                value="excluded"
                className="min-h-7 text-xs whitespace-normal"
              >
                <Trans comment="清理审阅标签，括号内是已排除、可恢复的章节数">
                  已排除（{excluded.length}）
                </Trans>
              </TabsTrigger>
            </TabsList>
            <TabsContent
              key={section}
              value={section}
              className="flex min-h-0 flex-col"
            >
              {section === "duplicates" ? (
                duplicateRows.length ? (
                  <div className="flex min-h-0 flex-col gap-2">
                    <p className="shrink-0 text-xs text-muted-foreground">
                      <Trans>
                        这些有正文的章节使用了相同的章号。系统会保留这些章节。
                      </Trans>
                    </p>
                    <ReviewList items={duplicateRows}>
                      {({ chapter, number, first }, index) => (
                        <li key={`${number}:${chapter.id}`}>
                          {first || index % PAGE_SIZE === 0 ? (
                            <h3 className="pt-2 text-xs font-medium">
                              <Trans comment="重号提醒中一组章节使用的同一个章号">
                                重复章号 {number}
                              </Trans>
                            </h3>
                          ) : null}
                          <ChapterReviewRow
                            chapter={chapter}
                            filename={filenames.get(chapter.sourceId)}
                            disabled={mutating}
                            onLocate={onLocate}
                          />
                        </li>
                      )}
                    </ReviewList>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    <Trans>没有发现正文重号。</Trans>
                  </p>
                )
              ) : entries.length ? (
                <ReviewList
                  items={entries}
                  toolbar={
                    <FieldLabel
                      htmlFor={selectAllId}
                      className="flex items-center gap-2 text-xs"
                    >
                      <Checkbox
                        id={selectAllId}
                        checked={allSelected}
                        indeterminate={!allSelected && selectedCount > 0}
                        disabled={mutating}
                        onCheckedChange={(checked) => {
                          setSelectedIds(
                            checked
                              ? new Set(
                                  entries.map(({ chapter }) => chapter.id),
                                )
                              : new Set(),
                          );
                        }}
                      />
                      <Trans comment="选择当前章节清理标签中所有页面的章节">
                        全选本组
                      </Trans>
                    </FieldLabel>
                  }
                >
                  {({ chapter, reason }) => (
                    <li key={chapter.id}>
                      <ChapterReviewRow
                        chapter={chapter}
                        filename={filenames.get(chapter.sourceId)}
                        reason={reason}
                        disabled={mutating}
                        selection={{
                          checked: selectedIds.has(chapter.id),
                          onChange: (checked) =>
                            selectChapter(chapter.id, checked),
                        }}
                        onLocate={restoring ? undefined : onLocate}
                      />
                    </li>
                  )}
                </ReviewList>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {restoring ? (
                    <Trans>没有已排除的章节。</Trans>
                  ) : (
                    <Trans>没有建议排除的章节。</Trans>
                  )}
                </p>
              )}
            </TabsContent>
          </Tabs>
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={mutating || !canCheckWithAi}
          onClick={onCheckWithAi}
        >
          <Trans>继续使用 AI 检查</Trans>
        </Button>
        {section !== "duplicates" && entries.length > 0 ? (
          <Button
            type="button"
            size="sm"
            disabled={mutating || selectedCount === 0}
            onClick={() => {
              const ids = entries
                .filter(({ chapter }) => selectedIds.has(chapter.id))
                .map(({ chapter }) => chapter.id);
              if (restoring) onConfirm([], ids);
              else onConfirm(ids, []);
            }}
          >
            {restoring ? (
              <Trans comment="恢复勾选的章节，括号内是所选章节数">
                恢复所选（{selectedCount}）
              </Trans>
            ) : (
              <Trans comment="排除勾选的章节，括号内是所选章节数">
                确认排除（{selectedCount}）
              </Trans>
            )}
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  );
}

function ReviewList<T>({
  items,
  toolbar,
  children,
}: {
  items: readonly T[];
  toolbar?: ReactNode;
  children: (item: T, index: number) => ReactNode;
}) {
  const { t } = useLingui();
  const [page, setPage] = useState(1);
  const list = useRef<HTMLUListElement>(null);
  const pageCount = Math.ceil(items.length / PAGE_SIZE);
  const offset = (page - 1) * PAGE_SIZE;

  function changePage(next: number) {
    setPage(next);
    if (list.current) list.current.scrollTop = 0;
  }

  return (
    <div className="flex min-h-0 flex-col gap-1">
      {toolbar || pageCount > 1 ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2">
          {toolbar}
          {pageCount > 1 ? (
            <Pagination
              aria-label={t`章节清理分页`}
              className="ms-auto me-0 w-auto justify-end"
            >
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious
                    disabled={page <= 1}
                    onClick={() => changePage(page - 1)}
                  >
                    <Trans>上一页</Trans>
                  </PaginationPrevious>
                </PaginationItem>
                <PaginationItem className="text-xs text-muted-foreground tabular-nums">
                  <span role="status">
                    {page} / {pageCount}
                  </span>
                </PaginationItem>
                <PaginationItem>
                  <PaginationNext
                    disabled={page >= pageCount}
                    onClick={() => changePage(page + 1)}
                  >
                    <Trans>下一页</Trans>
                  </PaginationNext>
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          ) : null}
        </div>
      ) : null}
      <ul
        ref={list}
        className="max-h-[min(22rem,45dvh)] min-h-0 divide-y overflow-y-auto overscroll-contain px-1"
      >
        {items
          .slice(offset, offset + PAGE_SIZE)
          .map((item, index) => children(item, offset + index))}
      </ul>
    </div>
  );
}

function ChapterReviewRow({
  chapter,
  filename,
  reason,
  disabled,
  selection,
  onLocate,
}: {
  chapter: Chapter;
  filename: string | undefined;
  reason?: CleanupReason;
  disabled: boolean;
  selection?: { checked: boolean; onChange: (checked: boolean) => void };
  onLocate?: (chapter: Chapter) => void;
}) {
  const rowId = useId();
  const checkboxId = `${rowId}-checkbox`;
  const detailsId = `${rowId}-details`;
  const locateId = `${rowId}-locate`;
  const heading = chapter.heading;
  const byteOffset = chapter.start;
  const details = (
    <span id={detailsId} className="block min-w-0 flex-1 wrap-anywhere">
      <span className="block text-sm">{chapter.title}</span>
      <span className="block text-xs text-muted-foreground">
        {filename ?? chapter.sourceId} ·{" "}
        {heading == null ? (
          <Trans comment="无标题行时显示章节在来源文件中的起始字节偏移">
            起始字节 {byteOffset}
          </Trans>
        ) : (
          <Trans>第 {heading + 1} 行</Trans>
        )}
        {reason ? (
          <>
            {" · "}
            {reason === "advertisement" ? (
              <Trans comment="章节清理原因，来源文件开头的广告章节">
                前置广告
              </Trans>
            ) : (
              <Trans comment="章节清理原因，只有标题且与相邻章节标题重复">
                仅含重复标题
              </Trans>
            )}
          </>
        ) : null}
      </span>
    </span>
  );

  return (
    <div className="flex min-h-9 min-w-0 items-center gap-2 py-1.5">
      {selection ? (
        <>
          <Checkbox
            id={checkboxId}
            aria-labelledby={detailsId}
            checked={selection.checked}
            disabled={disabled}
            onCheckedChange={selection.onChange}
          />
          <FieldLabel htmlFor={checkboxId} className="min-w-0 flex-1">
            {details}
          </FieldLabel>
        </>
      ) : (
        details
      )}
      {onLocate ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-labelledby={`${locateId} ${detailsId}`}
          disabled={disabled}
          onClick={() => onLocate(chapter)}
        >
          <span id={locateId}>
            <Trans>定位原文</Trans>
          </span>
        </Button>
      ) : null}
    </div>
  );
}

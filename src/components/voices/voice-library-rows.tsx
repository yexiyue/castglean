import { Trans, useLingui } from "@lingui/react/macro";
import {
  AudioLinesIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  PauseIcon,
  PlayIcon,
} from "@/components/icons";
import { ModelLogo } from "@/components/models/model-logo";
import {
  ListCard,
  ListCardSkeletons,
  ListCards,
  ListPagination,
  ListSkeletonRows,
  ListTable,
  type ListView,
  openFromRow,
} from "@/components/resource-list";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useListPagination } from "@/hooks/use-list-pagination";
import { cn } from "@/lib/utils";
import { formatVoiceDuration, formatVoiceSize } from "@/lib/voices";

export type VoiceListItem = {
  id: string;
  name: string;
  /** 预置音色所属模型的引擎标识，用于显示模型 logo。 */
  backend?: string | null;
  /** 预置音色的稳定标识（音色 ID）。 */
  detail?: string | null;
  description?: string | null;
  source?: string | null;
  /** 来源侧的次级标识（预置音色为引擎/模型，库内音色为入库时间）。 */
  sourceDetail?: string | null;
  duration?: number | null;
  bytes?: number | null;
};

/**
 * 音色列表：预置音色与我的音色共用资源列表骨架——表格视图为描边容器内的
 * 真实 table（粘性表头、内部滚动），卡片视图为内部滚动的紧凑网格，底栏分页。
 * 批量选择（我的音色导出）只在有 onSelect 时出现，两种视图都保留。
 */
export function VoiceLibraryRows({
  items,
  preset = false,
  view = "table",
  selected,
  activeId,
  playingId,
  loadingPlayId,
  onQuickPlay,
  onSelect,
  onOpen,
  resetKey,
  loading = false,
}: {
  items: VoiceListItem[];
  preset?: boolean;
  view?: ListView;
  selected?: Set<string>;
  /** 当前右侧检查器正在查看的音色 ID。 */
  activeId?: string | null;
  /** 正在快捷播放原始录音的音色 ID。 */
  playingId?: string | null;
  /** 正在读取原始录音的音色 ID。 */
  loadingPlayId?: string | null;
  /** 库内音色的行内快捷播放回调。 */
  onQuickPlay?: (id: string) => void;
  /** 批量提交：表头勾选一次交出整页的 ID，逐条提交会被旧的已选列表互相覆盖。 */
  onSelect?: (ids: string[], checked: boolean) => void;
  onOpen?: (id: string) => void;
  /** 过滤条件的摘要（搜索词、模型筛选等），变化即回到第一页。 */
  resetKey?: string;
  loading?: boolean;
}) {
  const { t, i18n } = useLingui();
  const pagination = useListPagination({
    scope: "voices",
    total: items.length,
    resetKey,
  });
  const pageItems = pagination.slice(items);
  const label = preset
    ? t({ message: "预置音色" })
    : t({ message: "我的音色" });

  // 音色 ID 缺失或与名称相同时不显示，避免一行「—」稀释表格结构。
  const voiceId = (item: VoiceListItem) => {
    const detail = item.detail?.trim();
    if (
      !detail ||
      detail.toLocaleLowerCase() === item.name.trim().toLocaleLowerCase()
    )
      return null;
    return detail;
  };

  const openLabel = (item: VoiceListItem) =>
    preset
      ? t({
          message: `打开音色「${item.name}」的试听配置，模型：${item.source ?? "—"}`,
          comment: "打开指定预置音色的试听配置，包含完整模型名称",
        })
      : t({
          message: `查看音色「${item.name}」`,
          comment: "打开指定库内音色的详情面板",
        });

  const selectBox = (id: string, name: string) =>
    selected ? (
      <Checkbox
        checked={selected.has(id)}
        disabled={!onSelect}
        aria-label={t({
          message: `选择音色「${name}」`,
          comment: "音色列表的批量导出选择框，包含音色名",
        })}
        onCheckedChange={(checked) => onSelect?.([id], checked === true)}
      />
    ) : null;

  const quickPlayButton = (item: VoiceListItem) => {
    if (preset || !onQuickPlay) return null;
    const playing = playingId === item.id;
    const busy = loadingPlayId === item.id;
    return (
      <Button
        type="button"
        size="icon-xs"
        variant={playing ? "secondary" : "ghost"}
        disabled={busy}
        aria-pressed={playing}
        aria-label={
          playing
            ? t({
                message: `停止播放音色「${item.name}」的原始录音`,
                comment: "在我的音色列表中直接停止当前原始录音",
              })
            : t({
                message: `播放音色「${item.name}」的原始录音`,
                comment: "在我的音色列表中直接播放原始录音，不打开详情",
              })
        }
        onClick={(event) => {
          event.stopPropagation();
          onQuickPlay(item.id);
        }}
      >
        {busy ? (
          <LoaderCircleIcon
            aria-hidden="true"
            className="size-3.5 motion-safe:animate-spin"
          />
        ) : playing ? (
          <PauseIcon aria-hidden="true" className="size-3.5" />
        ) : (
          <PlayIcon aria-hidden="true" className="size-3.5" />
        )}
      </Button>
    );
  };

  // 录音时长与大小的组合，库内音色的次级说明。
  const meta = (item: VoiceListItem) =>
    !preset && (item.duration != null || item.bytes != null)
      ? `${
          formatVoiceDuration(item.duration, i18n.locale) ?? "—"
        } s · ${formatVoiceSize(item.bytes, i18n.locale)}`
      : null;

  // 行首标识：预置音色用所属模型的 logo，库内音色用通用音色图标。
  const rowIcon = (item: VoiceListItem) =>
    preset && item.backend ? (
      <ModelLogo backend={item.backend} size="sm" />
    ) : (
      <AudioLinesIcon
        aria-hidden="true"
        className="size-5 shrink-0 text-muted-foreground"
      />
    );
  const cardIcon = (item: VoiceListItem) =>
    preset && item.backend ? (
      <ModelLogo backend={item.backend} />
    ) : (
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/50 text-muted-foreground"
      >
        <AudioLinesIcon className="size-5" />
      </span>
    );

  // 名称下方的次级文字：预置音色为音色 ID，库内音色为描述。
  const secondary = (item: VoiceListItem) =>
    preset ? voiceId(item) : item.description?.trim() || null;

  // 表头勾选框：本页全选时勾选，部分选中时半选。
  const selectedOnPage = selected
    ? pageItems.filter((item) => selected.has(item.id)).length
    : 0;
  const allOnPageSelected =
    pageItems.length > 0 && selectedOnPage === pageItems.length;
  const someOnPageSelected = selectedOnPage > 0 && !allOnPageSelected;

  const footer = !loading && (
    <ListPagination
      label={label}
      total={items.length}
      page={pagination.page}
      pageCount={pagination.pageCount}
      pageSize={pagination.pageSize}
      onPageChange={pagination.setPage}
      onPageSizeChange={pagination.setPageSize}
    />
  );

  if (!loading && !items.length) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {view === "cards" ? (
        <ListCards scrollKey={pagination.page}>
          {loading && (
            <ListCardSkeletons selection={!preset} description={!preset} />
          )}
          {pageItems.map((item) => (
            <ListCard
              key={item.id}
              active={activeId === item.id}
              leading={selectBox(item.id, item.name)}
              action={quickPlayButton(item)}
              icon={cardIcon(item)}
              title={item.name}
              description={
                preset ? undefined : item.description?.trim() || undefined
              }
              meta={
                [
                  item.source?.trim(),
                  preset ? item.sourceDetail?.trim() : meta(item),
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              openLabel={openLabel(item)}
              onOpen={onOpen ? () => onOpen(item.id) : undefined}
            />
          ))}
        </ListCards>
      ) : (
        <ListTable label={label} scrollKey={pagination.page}>
          <TableHeader sticky>
            <TableRow>
              {!preset && loading ? (
                <TableHead width="icon" />
              ) : selected ? (
                <TableHead width="icon">
                  <Checkbox
                    checked={allOnPageSelected}
                    indeterminate={someOnPageSelected}
                    disabled={!onSelect}
                    aria-label={t({
                      comment: "勾选后选中当前页显示的全部音色",
                      message: "选择本页全部音色",
                    })}
                    onCheckedChange={(checked) =>
                      onSelect?.(
                        pageItems.map((item) => item.id),
                        checked === true,
                      )
                    }
                  />
                </TableHead>
              ) : null}
              <TableHead width="full">
                <Trans comment="音色列表的名称与描述列">音色</Trans>
              </TableHead>
              {preset ? (
                <TableHead truncate="md" className="@min-[768px]:max-w-80">
                  <Trans comment="预置音色所属的语音模型">所属模型</Trans>
                </TableHead>
              ) : (
                <>
                  <TableHead
                    truncate="sm"
                    className="hidden @min-[520px]:table-cell"
                  >
                    <Trans comment="声音的来源引擎或用户录音">来源</Trans>
                  </TableHead>
                  <TableHead width="time" alignText="end">
                    <Trans comment="音色导入本设备音色库的时间列">
                      入库时间
                    </Trans>
                  </TableHead>
                  <TableHead width="time" alignText="end">
                    <Trans comment="音色录音时长与大小的组合列">录音</Trans>
                  </TableHead>
                </>
              )}
              <TableHead width="icon">
                <span className="sr-only">
                  <Trans comment="音色行末尾的操作列">操作</Trans>
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && (
              <ListSkeletonRows>
                {!preset && (
                  <TableCell width="icon">
                    <Skeleton className="size-4" />
                  </TableCell>
                )}
                <TableCell>
                  <div className="flex h-9 items-center gap-2">
                    <Skeleton className="size-5 shrink-0" />
                    <div className="grid min-w-0 flex-1 gap-1">
                      <Skeleton className="h-3.5 w-28 max-w-full" />
                      <Skeleton className="h-2.5 w-16 max-w-full" />
                    </div>
                  </div>
                </TableCell>
                {preset ? (
                  <TableCell truncate="md" className="@min-[768px]:max-w-80">
                    <div className="grid gap-1">
                      <Skeleton className="h-3 w-20 max-w-full" />
                      <Skeleton className="h-2.5 w-12 max-w-full" />
                    </div>
                  </TableCell>
                ) : (
                  <>
                    <TableCell
                      truncate="sm"
                      className="hidden @min-[520px]:table-cell"
                    >
                      <Skeleton className="h-3 w-16" />
                    </TableCell>
                    <TableCell width="time">
                      <Skeleton className="ml-auto h-3 w-14 max-w-full" />
                    </TableCell>
                    <TableCell width="time">
                      <Skeleton className="ml-auto h-3 w-12 max-w-full" />
                    </TableCell>
                  </>
                )}
                <TableCell width="icon" />
              </ListSkeletonRows>
            )}
            {pageItems.map((item) => {
              const detail = secondary(item);
              const open = () => onOpen?.(item.id);
              const active = activeId === item.id;
              return (
                <TableRow
                  key={item.id}
                  interactive={!!onOpen}
                  data-selected={active || undefined}
                  className={cn(active && "bg-muted/60")}
                  onClick={(event) => openFromRow(event, open)}
                >
                  {selected ? (
                    <TableCell width="icon" overlap>
                      {selectBox(item.id, item.name)}
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <button
                      type="button"
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                      disabled={!onOpen}
                      aria-current={active ? "true" : undefined}
                      aria-label={openLabel(item)}
                      onClick={open}
                    >
                      {rowIcon(item)}
                      <span className="min-w-0">
                        <span className="block text-sm font-medium wrap-anywhere">
                          {item.name}
                        </span>
                        {detail ? (
                          <span
                            className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums"
                            title={detail}
                          >
                            {detail}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </TableCell>
                  {preset ? (
                    <TableCell
                      tone="muted"
                      truncate="md"
                      className="@min-[768px]:max-w-80"
                      title={item.source?.trim() || undefined}
                    >
                      <span className="block truncate">
                        {item.source?.trim() || "—"}
                      </span>
                      {item.sourceDetail?.trim() ? (
                        <span className="block truncate tabular-nums">
                          {item.sourceDetail.trim()}
                        </span>
                      ) : null}
                    </TableCell>
                  ) : (
                    <>
                      <TableCell
                        tone="muted"
                        truncate="sm"
                        className="hidden @min-[520px]:table-cell"
                        title={item.source?.trim() || undefined}
                      >
                        {item.source?.trim() || "—"}
                      </TableCell>
                      <TableCell
                        tone="muted"
                        numeric
                        alignText="end"
                        width="time"
                      >
                        {item.sourceDetail?.trim() || "—"}
                      </TableCell>
                      <TableCell
                        tone="muted"
                        numeric
                        alignText="end"
                        width="time"
                      >
                        {meta(item) ?? "—"}
                      </TableCell>
                    </>
                  )}
                  <TableCell
                    width="icon"
                    tone="muted"
                    overlap={!preset && !!onQuickPlay}
                  >
                    <div className="flex items-center justify-end gap-1">
                      {quickPlayButton(item)}
                      <ChevronRightIcon
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </ListTable>
      )}
      {footer}
    </div>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LoaderCircleIcon, PlayIcon, SquareIcon } from "@/components/icons";
import { ResourceStatus } from "@/components/models/model-resource-feedback";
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
import { Badge } from "@/components/ui/badge";
import { Button, PlainButton } from "@/components/ui/button";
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
import type { ResourceState } from "@/lib/models";
import { cn } from "@/lib/utils";
import { voiceRecordingSummary } from "@/lib/voices";
import { PresetVoiceItemMenu, VoiceItemMenu } from "./voice-item-menu";
import { VoiceMark } from "./voice-mark";

export type VoiceListItem = {
  id: string;
  name: string;
  /** 预置音色的稳定标识（音色 ID）。 */
  detail?: string | null;
  showId?: boolean;
  description?: string | null;
  source?: string | null;
  /** 来源侧的次级标识（预置音色为引擎/模型，库内音色为入库时间）。 */
  sourceDetail?: string | null;
  /** 预置音色所属模型的就绪状态。 */
  resource?: ResourceState;
  /** 预置音色所属模型是否已就绪且支持快捷试听。 */
  playable?: boolean;
  /** 是否为所属模型的默认预置音色。 */
  isDefault?: boolean;
  duration?: number | null;
  bytes?: number | null;
};

function PresetDetail({
  text,
  compactId = false,
}: {
  text?: string | null;
  compactId?: boolean;
}) {
  if (!text) return null;
  return (
    <span
      className={cn(
        "mt-0.5 block truncate text-xs text-muted-foreground",
        compactId && "tabular-nums @min-[840px]:hidden",
      )}
      title={text}
    >
      {text}
    </span>
  );
}

export type VoiceRowActions = {
  onRename: (id: string) => void;
  onExport: (id: string) => void;
  onDelete: (id: string) => void;
  busy?: (id: string) => boolean;
  exportBusy?: boolean;
};

export type PresetRowActions = {
  onOpen: (id: string) => void;
  onCopyId: (id: string) => void;
  onOpenModel: (id: string) => void;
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
  itemActions,
  presetActions,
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
  /** 库内音色单条快捷操作（重命名 / 导出 / 删除），支持 ⋯ 菜单与右键唤出。 */
  itemActions?: VoiceRowActions;
  /** 预置音色单条快捷操作（试听配置 / 复制 ID / 查看所属模型），支持 ⋯ 菜单与右键唤出。 */
  presetActions?: PresetRowActions;
  /** 过滤条件的摘要（搜索词、模型筛选等），变化即回到第一页。 */
  resetKey?: string;
  loading?: boolean;
}) {
  const { t, i18n } = useLingui();
  const [menuId, setMenuId] = useState<string | null>(null);
  const pagination = useListPagination({
    scope: "voices",
    total: items.length,
    resetKey,
  });
  const pageItems = pagination.slice(items);
  const selecting = !!selected;
  const label = preset ? t({ message: "预置音色" }) : t({ message: "音色库" });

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

  const identifier = (item: VoiceListItem) =>
    item.showId ? voiceId(item) : null;
  const caption = (item: VoiceListItem) =>
    [item.source, identifier(item)].filter(Boolean).join(" · ");
  const openLabel = (item: VoiceListItem) =>
    preset
      ? t({
          message: `打开音色「${item.name}」的试听配置，模型：${caption(item) || "—"}`,
          comment: "打开指定预置音色的试听配置，包含完整模型名称",
        })
      : selecting
        ? t({
            message: `切换选择音色「${item.name}」`,
            comment: "选择模式下点击卡片或行切换该音色的选中状态",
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
    if (!onQuickPlay) return null;
    const playing = playingId === item.id;
    const busy = loadingPlayId === item.id;
    const unavailable = preset && item.playable === false;
    return (
      <Button
        type="button"
        data-static-press=""
        size="icon"
        variant={playing ? "default" : "secondary"}
        disabled={busy || unavailable}
        aria-pressed={playing}
        title={
          unavailable
            ? t({
                message: "模型未就绪，请先在模型中心准备模型",
                comment: "预置音色所属模型未下载完成时的试听按钮提示",
              })
            : undefined
        }
        aria-label={
          preset
            ? t({
                message: `快捷试听音色「${item.name}」`,
                comment: "在预置音色列表中直接发起试听合成",
              })
            : playing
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
          <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" />
        ) : playing ? (
          <SquareIcon aria-hidden />
        ) : (
          <PlayIcon aria-hidden />
        )}
      </Button>
    );
  };

  const rowMenu = (item: VoiceListItem) => {
    if (preset) {
      if (!presetActions) return null;
      return (
        <PresetVoiceItemMenu
          voiceName={item.name}
          subtle
          open={menuId === item.id}
          onOpenChange={(next) => setMenuId(next ? item.id : null)}
          onOpen={() => presetActions.onOpen(item.id)}
          onCopyId={() => presetActions.onCopyId(item.id)}
          onOpenModel={() => presetActions.onOpenModel(item.id)}
        />
      );
    }
    if (selecting || !itemActions) return null;
    return (
      <VoiceItemMenu
        voiceName={item.name}
        subtle
        open={menuId === item.id}
        onOpenChange={(next) => setMenuId(next ? item.id : null)}
        busy={itemActions.busy?.(item.id)}
        exportBusy={itemActions.exportBusy}
        onRename={() => itemActions.onRename(item.id)}
        onExport={() => itemActions.onExport(item.id)}
        onDelete={() => itemActions.onDelete(item.id)}
      />
    );
  };

  const openRow = (item: VoiceListItem) => {
    if (selecting && selected && onSelect) {
      onSelect([item.id], !selected.has(item.id));
      return;
    }
    onOpen?.(item.id);
  };

  const openContextMenu = (
    item: VoiceListItem,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    if (preset) {
      if (!presetActions) return;
      event.preventDefault();
      setMenuId(item.id);
      return;
    }
    if (selecting || !itemActions) return;
    event.preventDefault();
    setMenuId(item.id);
  };

  const meta = (item: VoiceListItem) =>
    voiceRecordingSummary(item, i18n.locale);
  const secondary = (item: VoiceListItem) =>
    preset ? identifier(item) : item.description?.trim() || null;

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
          {loading && <ListCardSkeletons />}
          {pageItems.map((item) => (
            <ListCard
              key={item.id}
              active={
                selecting ? !!selected?.has(item.id) : activeId === item.id
              }
              leading={selectBox(item.id, item.name)}
              showChevron={false}
              action={
                onQuickPlay ||
                (preset ? !!presetActions : !selecting && !!itemActions) ? (
                  <div className="flex items-center gap-0.5">
                    {quickPlayButton(item)}
                    {rowMenu(item)}
                  </div>
                ) : null
              }
              className={cn(
                "group/voice-row justify-center gap-2 rounded-lg bg-card p-3 hover:border-foreground/25 [&>div:first-child]:items-center",
                (selecting ? selected?.has(item.id) : activeId === item.id) &&
                  "border-foreground/30 bg-muted/70",
              )}
              icon={<VoiceMark name={item.name} />}
              title={
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{item.name}</span>
                    {preset && item.isDefault && (
                      <Badge
                        variant="secondary"
                        className="shrink-0 font-normal"
                      >
                        <Trans comment="所属模型的默认预置音色标签">默认</Trans>
                      </Badge>
                    )}
                  </span>
                  {preset && (
                    <span
                      className="line-clamp-2 text-xs font-normal wrap-anywhere text-muted-foreground"
                      title={[item.source, item.sourceDetail, voiceId(item)]
                        .filter(Boolean)
                        .join(" · ")}
                    >
                      {caption(item)}
                    </span>
                  )}
                </span>
              }
              description={item.description?.trim() || undefined}
              meta={
                preset
                  ? item.resource && (
                      <ResourceStatus
                        layout="compact"
                        name={item.source?.trim() || item.name}
                        resource={item.resource}
                      />
                    )
                  : meta(item) || undefined
              }
              openLabel={openLabel(item)}
              onOpen={selecting || onOpen ? () => openRow(item) : undefined}
              onContextMenu={(event) => openContextMenu(item, event)}
            />
          ))}
        </ListCards>
      ) : (
        <ListTable label={label} scrollKey={pagination.page}>
          <TableHeader sticky>
            <TableRow>
              {selected ? (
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
              <TableHead className="w-full max-w-0 @min-[840px]:w-44 @min-[840px]:max-w-44 @min-[840px]:min-w-44 @min-[1080px]:w-52 @min-[1080px]:max-w-52 @min-[1080px]:min-w-52">
                <Trans comment="音色列表的名称列">音色</Trans>
              </TableHead>
              {preset ? (
                <>
                  <TableHead className="hidden @min-[840px]:table-cell @min-[840px]:w-40 @min-[840px]:max-w-40 @min-[840px]:min-w-40 @min-[1080px]:w-44 @min-[1080px]:max-w-44 @min-[1080px]:min-w-44">
                    <Trans comment="预置音色的稳定标识列">标识</Trans>
                  </TableHead>
                  <TableHead className="w-44 max-w-44 min-w-36 @min-[840px]:w-full @min-[840px]:max-w-0 @min-[840px]:min-w-0">
                    <Trans comment="预置音色所属的语音模型">所属模型</Trans>
                  </TableHead>
                  <TableHead className="hidden @min-[600px]:table-cell @min-[600px]:min-w-24 @min-[840px]:min-w-28">
                    <Trans comment="预置音色所属模型的就绪状态列">状态</Trans>
                  </TableHead>
                </>
              ) : (
                <>
                  <TableHead className="hidden w-full max-w-0 @min-[840px]:table-cell">
                    <Trans comment="音色列表的声音描述列">描述</Trans>
                  </TableHead>
                  <TableHead
                    truncate="sm"
                    className="hidden @min-[520px]:table-cell @min-[840px]:min-w-28"
                  >
                    <Trans comment="声音的来源引擎或用户录音">来源</Trans>
                  </TableHead>
                  <TableHead
                    width="time"
                    alignText="end"
                    className="hidden @min-[600px]:table-cell @min-[840px]:min-w-28"
                  >
                    <Trans comment="音色导入本设备音色库的时间列">
                      入库时间
                    </Trans>
                  </TableHead>
                  <TableHead
                    width="time"
                    alignText="end"
                    className="@min-[840px]:min-w-32"
                  >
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
                {selected && (
                  <TableCell width="icon">
                    <Skeleton className="size-4" />
                  </TableCell>
                )}
                <TableCell className="w-full max-w-0 @min-[840px]:w-44 @min-[840px]:max-w-44 @min-[840px]:min-w-44 @min-[1080px]:w-52 @min-[1080px]:max-w-52 @min-[1080px]:min-w-52">
                  <div className="flex h-9 items-center gap-2">
                    <Skeleton className="size-5 shrink-0" />
                    <div className="grid min-w-0 flex-1 gap-1">
                      <Skeleton className="h-3.5 w-28 max-w-full" />
                    </div>
                  </div>
                </TableCell>
                {preset ? (
                  <>
                    <TableCell className="hidden @min-[840px]:table-cell @min-[840px]:w-40 @min-[840px]:max-w-40 @min-[840px]:min-w-40 @min-[1080px]:w-44 @min-[1080px]:max-w-44 @min-[1080px]:min-w-44">
                      <Skeleton className="h-3 w-20 max-w-full" />
                    </TableCell>
                    <TableCell className="w-44 max-w-44 min-w-36 @min-[840px]:w-full @min-[840px]:max-w-0 @min-[840px]:min-w-0">
                      <Skeleton className="h-3 w-44 max-w-full" />
                    </TableCell>
                    <TableCell className="hidden @min-[600px]:table-cell @min-[600px]:min-w-24 @min-[840px]:min-w-28">
                      <Skeleton className="h-4 w-14" />
                    </TableCell>
                  </>
                ) : (
                  <>
                    <TableCell className="hidden w-full max-w-0 @min-[840px]:table-cell">
                      <Skeleton className="h-3 w-56 max-w-full" />
                    </TableCell>
                    <TableCell
                      truncate="sm"
                      className="hidden @min-[520px]:table-cell"
                    >
                      <Skeleton className="h-3 w-16" />
                    </TableCell>
                    <TableCell
                      width="time"
                      className="hidden @min-[600px]:table-cell"
                    >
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
              const open = () => openRow(item);
              const active = selecting
                ? !!selected?.has(item.id)
                : activeId === item.id;
              return (
                <TableRow
                  key={item.id}
                  interactive={selecting || !!onOpen}
                  data-selected={active || undefined}
                  className={cn("group/voice-row", active && "bg-muted/70")}
                  onClick={(event) => openFromRow(event, open)}
                  onContextMenu={(event) => openContextMenu(item, event)}
                >
                  {selected ? (
                    <TableCell width="icon" overlap>
                      {selectBox(item.id, item.name)}
                    </TableCell>
                  ) : null}
                  <TableCell className="w-full max-w-0 @min-[840px]:w-44 @min-[840px]:max-w-44 @min-[840px]:min-w-44 @min-[1080px]:w-52 @min-[1080px]:max-w-52 @min-[1080px]:min-w-52">
                    <PlainButton
                      type="button"
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                      disabled={!onOpen}
                      aria-current={active ? "true" : undefined}
                      aria-label={openLabel(item)}
                      onClick={open}
                    >
                      <VoiceMark name={item.name} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="truncate text-sm font-medium"
                            title={item.name}
                          >
                            {item.name}
                          </span>
                          {preset && item.isDefault && (
                            <Badge
                              variant="secondary"
                              className="shrink-0 font-normal"
                            >
                              <Trans comment="所属模型的默认预置音色标签">
                                默认
                              </Trans>
                            </Badge>
                          )}
                        </span>
                        {preset && (
                          <>
                            <PresetDetail text={item.description} />
                            <PresetDetail text={detail} compactId />
                          </>
                        )}
                      </span>
                    </PlainButton>
                  </TableCell>
                  {preset ? (
                    <>
                      <TableCell
                        tone="muted"
                        className="hidden truncate font-mono @min-[840px]:table-cell @min-[840px]:w-40 @min-[840px]:max-w-40 @min-[840px]:min-w-40 @min-[1080px]:w-44 @min-[1080px]:max-w-44 @min-[1080px]:min-w-44"
                        title={item.detail?.trim() || undefined}
                      >
                        {item.detail?.trim() || "—"}
                      </TableCell>
                      <TableCell
                        tone="muted"
                        className="w-44 max-w-44 min-w-36 truncate @min-[840px]:w-full @min-[840px]:max-w-0 @min-[840px]:min-w-0"
                        title={[item.source, item.sourceDetail, voiceId(item)]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        {item.source?.trim() || "—"}
                      </TableCell>
                      <TableCell className="hidden @min-[600px]:table-cell @min-[600px]:min-w-24 @min-[840px]:min-w-28">
                        {item.resource ? (
                          <ResourceStatus
                            name={item.source?.trim() || item.name}
                            resource={item.resource}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            —
                          </span>
                        )}
                      </TableCell>
                    </>
                  ) : (
                    <>
                      <TableCell
                        tone="muted"
                        className="hidden w-full max-w-0 truncate @min-[840px]:table-cell"
                        title={detail || undefined}
                      >
                        {detail || "—"}
                      </TableCell>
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
                        className="hidden @min-[600px]:table-cell"
                      >
                        {item.sourceDetail?.trim() || "—"}
                      </TableCell>
                      <TableCell
                        tone="muted"
                        numeric
                        alignText="end"
                        width="time"
                      >
                        {meta(item) || "—"}
                      </TableCell>
                    </>
                  )}
                  <TableCell
                    width="icon"
                    tone="muted"
                    overlap={
                      !!onQuickPlay ||
                      (preset ? !!presetActions : !!itemActions)
                    }
                  >
                    <div className="flex items-center justify-end gap-1">
                      {quickPlayButton(item)}
                      {rowMenu(item)}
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

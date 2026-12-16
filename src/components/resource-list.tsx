import { Plural, Trans, useLingui } from "@lingui/react/macro";
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import {
  type AppIcon,
  ChevronRightIcon,
  LayoutGridIcon,
  LoaderCircleIcon,
  RowsIcon,
} from "@/components/icons";
import { PlainButton } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationNext,
  PaginationPage,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LIST_PAGE_SIZES, pageList } from "@/lib/list-pagination";
import { cn } from "@/lib/utils";

export type ListView = "cards" | "table";

/**
 * 资源列表的统一骨架。模型中心的语音合成模型与音色设计引擎、音色中心的
 * 预置音色与我的音色共用：页头下依次为工具栏、列表区、底栏，前两段固定，
 * 仅列表区内部滚动。页面只负责定义各自的行与列。
 */

/** 列表页的内容列：与页头同享全宽流式画布与两侧内边距，底部为常驻播放器留白。 */
export function ListPage({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="list-page"
      className="flex min-h-0 w-full flex-1 flex-col gap-4 px-5 pt-5 pb-8"
    >
      {children}
    </div>
  );
}

/** 列表与占满剩余空间的状态共用一个结果区。 */
export function ListResults({
  children,
  loadingLabel,
  scroll = true,
  className,
}: {
  children: ReactNode;
  loadingLabel?: string;
  scroll?: boolean;
  className?: string;
}) {
  return (
    <>
      <span className="sr-only" role="status">
        {loadingLabel}
      </span>
      <div
        data-slot="list-results"
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          scroll && "overflow-auto",
          className,
        )}
        aria-busy={loadingLabel ? true : undefined}
        aria-hidden={loadingLabel ? true : undefined}
        inert={!!loadingLabel}
      >
        {children}
      </div>
    </>
  );
}

export function ListRefreshing({ label }: { label: string }) {
  return (
    <span role="status" className="flex items-center text-muted-foreground">
      <LoaderCircleIcon
        aria-hidden="true"
        className="size-4 motion-safe:animate-spin"
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function ListRefreshError({
  message,
  action,
}: {
  message: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span role="alert" className="text-destructive">
        {message}
      </span>
      {action}
    </div>
  );
}

/**
 * 工具栏：搜索与筛选在左，批量操作与视图切换在右，同一行高与间距。
 * 右侧操作组靠右锚定（换行后也是）：组内控件的横向位置只取决于它右边的
 * 元素，已选数量等左侧内容变化时，导出这类控件不会左右移动。
 */
export function ListToolbar({
  leading,
  trailing,
}: {
  leading?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div
      data-slot="list-toolbar"
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-3">{leading}</div>
      {trailing ? (
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          {trailing}
        </div>
      ) : null}
    </div>
  );
}

/** 表格与卡片视图的分段切换：单击切换，当前视图常显按下态。 */
export function ListViewToggle({
  value,
  onChange,
}: {
  value: ListView;
  onChange: (view: ListView) => void;
}) {
  const { t } = useLingui();
  const item = (view: ListView, label: string, Icon: AppIcon) => (
    <Tooltip>
      <TooltipTrigger
        render={
          <ToggleGroupItem
            value={view}
            aria-label={label}
            className="text-muted-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground"
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
  return (
    <ToggleGroup
      variant="outline"
      spacing={0}
      aria-label={t({
        comment: "表格与卡片视图切换控件的无障碍名称",
        message: "视图",
      })}
      value={[value]}
      onValueChange={(next) => {
        const view = next[0];
        if (view === "cards" || view === "table") onChange(view);
      }}
    >
      {item(
        "table",
        t({ comment: "以紧凑表格浏览列表", message: "表格视图" }),
        RowsIcon,
      )}
      {item(
        "cards",
        t({ comment: "以卡片网格浏览列表", message: "卡片视图" }),
        LayoutGridIcon,
      )}
    </ToggleGroup>
  );
}

/**
 * 整行可点的行级处理：行内控件（名称按钮、勾选框等）自己响应，
 * 其余区域交给 onOpen。表格行在 WebKit 不可定位，不能用拉伸覆盖层。
 */
export function openFromRow(
  event: MouseEvent<HTMLTableRowElement>,
  onOpen: () => void,
) {
  if (
    (event.target as HTMLElement).closest("button, a, input, [role='checkbox']")
  )
    return;
  onOpen();
}

/**
 * 行底进度条：表格行与卡片共用 `list-progress`，以背景渐变在底边画 3px
 * 细条。表格行在 WebKit 不可定位，不能靠行内绝对定位的子元素来画。
 */
const progressClass = (progress: { value: number } | null | undefined) =>
  progress ? "list-progress" : undefined;

/**
 * 滚动归零：key 变化（如翻页）时把容器滚回顶部。key 只是触发条件，
 * 不参与计算。
 */
function useScrollReset<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    void key;
    if (ref.current) ref.current.scrollTop = 0;
  }, [key]);
  return ref;
}

/**
 * 表格框架：描边容器、内部滚动、粘性表头与整行吸附。scrollKey 变化
 * （如翻页）时把滚动归零，使新页首行完整位于粘性表头之下。
 * `fill={false}` 用于嵌在表单等随页面滚动区域里的小列表：按内容自然
 * 撑高，不占满剩余高度，也不内部滚动；名称由外层带名称的区域提供。
 */
export function ListTable({
  label,
  scrollKey,
  fill = true,
  children,
}: {
  /** 表格的无障碍名称；外层已有带名称的区域时可省略。 */
  label?: string;
  scrollKey?: unknown;
  /** 是否占满所在列的剩余高度并只在内部滚动。 */
  fill?: boolean;
  children: ReactNode;
}) {
  const scroll = useScrollReset<HTMLDivElement>(scrollKey);
  const table = <Table aria-label={label}>{children}</Table>;
  if (!fill)
    return (
      <div
        data-slot="list-table"
        className="@container min-w-0 overflow-hidden rounded-xl border border-border bg-card"
      >
        {table}
      </div>
    );
  return (
    <div
      data-slot="list-table"
      className="@container flex min-h-44 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card"
    >
      <div
        ref={scroll}
        className="min-h-0 flex-1 snap-y snap-proximity scroll-pt-10 overflow-auto inert:overflow-hidden [&_tr[data-slot=table-row]]:snap-start"
      >
        {table}
      </div>
    </div>
  );
}

/** 卡片框架：内部滚动的自适应网格，滚动归零规则与表格一致。 */
export function ListCards({
  scrollKey,
  children,
}: {
  scrollKey?: unknown;
  children: ReactNode;
}) {
  const scroll = useScrollReset<HTMLUListElement>(scrollKey);
  return (
    <div
      data-slot="list-cards"
      className="flex min-h-44 min-w-0 flex-1 flex-col"
    >
      <ul
        ref={scroll}
        className="grid min-h-0 flex-1 list-none grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] content-start gap-3 overflow-y-auto pr-1 inert:overflow-hidden"
      >
        {children}
      </ul>
    </div>
  );
}

/**
 * 卡片：官方 Item。整卡是唯一的打开入口（覆盖层按钮），勾选框在其上，
 * 状态徽章与进入箭头在右上，次级说明在底部一行（没有则不占行）。
 * 进度与表格行共用背景细条。
 */
export function ListCard({
  icon,
  title,
  description,
  meta,
  status,
  leading,
  action,
  active = false,
  progress,
  openLabel,
  onOpen,
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  status?: ReactNode;
  leading?: ReactNode;
  action?: ReactNode;
  active?: boolean;
  progress?: { value: number; paused?: boolean } | null;
  openLabel?: string;
  onOpen?: () => void;
}) {
  return (
    <Item
      render={<li />}
      size="sm"
      variant="outline"
      data-slot="list-card"
      data-selected={active || undefined}
      data-progress-paused={progress?.paused || undefined}
      className={cn(
        "relative min-w-0 flex-col flex-nowrap items-stretch gap-2 rounded-xl p-3",
        openLabel && "hover:bg-muted/50",
        active && "border-foreground/20 bg-muted/60",
        progressClass(progress),
      )}
      style={
        {
          "--list-progress": progress
            ? `${Math.min(100, Math.max(0, progress.value))}%`
            : undefined,
        } as CSSProperties
      }
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {leading ? (
          <div className="relative z-10 flex shrink-0 items-center">
            {leading}
          </div>
        ) : null}
        <ItemMedia>{icon}</ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-none wrap-anywhere">
            {title}
          </ItemTitle>
        </ItemContent>
        <div className="flex shrink-0 items-center gap-1.5">
          {action ? (
            <div className="relative z-10 flex shrink-0 items-center">
              {action}
            </div>
          ) : null}
          {status}
          {openLabel && (
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
          )}
        </div>
      </div>
      {/* 说明独占整行：留在标题行会被右侧状态挤成窄列，出现孤字换行。 */}
      {description && openLabel ? (
        <ItemDescription className="text-xs leading-4 wrap-anywhere">
          {description}
        </ItemDescription>
      ) : (
        description
      )}
      {meta ? (
        <ItemFooter className="basis-auto text-xs text-muted-foreground">
          <div className="min-w-0 truncate tabular-nums">{meta}</div>
        </ItemFooter>
      ) : null}
      {openLabel && (
        <PlainButton
          type="button"
          data-slot="list-card-open"
          aria-label={openLabel}
          aria-current={active ? "true" : undefined}
          disabled={!onOpen}
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        />
      )}
    </Item>
  );
}

const skeletonRows = [1, 2, 3, 4, 5, 6];

/** 从首行开始占位，列宽与响应式可见性由调用方的表头和单元格决定。 */
export function ListSkeletonRows({
  children,
  compact = false,
}: {
  children: ReactNode;
  compact?: boolean;
}) {
  return (compact ? skeletonRows.slice(0, 2) : skeletonRows).map((row) => (
    <TableRow key={row}>{children}</TableRow>
  ));
}

export function ListCardSkeletons({
  selection = false,
  description = true,
  status = false,
}: {
  selection?: boolean;
  description?: boolean;
  status?: boolean;
}) {
  return skeletonRows.map((row) => (
    <ListCard
      key={row}
      leading={selection ? <Skeleton className="size-4" /> : undefined}
      icon={<Skeleton className="size-9" />}
      title={<Skeleton className="h-4 w-24 max-w-full" />}
      description={description ? <Skeleton className="h-4 w-32" /> : undefined}
      meta={<Skeleton className="h-4 w-20" />}
      status={status ? <Skeleton className="h-4 w-12" /> : undefined}
    />
  ));
}

/**
 * 分页底栏：左侧计数与每页行数，右侧数字页码（贴齐内容列右缘，与
 * 工具栏右侧的控件同一条边）。只有一页时只显示计数；每页行数仅在条目数
 * 超过最小页长时出现。窄宽度下收起前后页文字与范围，实在放不下时页码
 * 整组换到下一行，仍靠右。
 */
export function ListPagination({
  label,
  total,
  page,
  pageCount,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  /** 列表名称，用于分页导航的无障碍名称。 */
  label: string;
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const paginated = pageCount > 1;
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  return (
    <div
      data-slot="list-pagination"
      className="@container flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-3"
    >
      <div
        aria-live="polite"
        className="flex min-w-0 shrink-0 items-center gap-x-3 text-xs whitespace-nowrap text-muted-foreground"
      >
        {paginated ? (
          <span className="tabular-nums @max-[559px]:sr-only">
            <Trans comment="当前页范围与过滤后总数">
              第 {from}–{to} 项，共 {total} 项
            </Trans>
          </span>
        ) : null}
        <span
          aria-hidden={paginated}
          className={cn("tabular-nums", paginated && "@min-[560px]:hidden")}
        >
          <Plural value={total} other="共 # 项" />
        </span>
        {paginated ? (
          <div className="flex items-center gap-2">
            <Label
              htmlFor={id}
              className="text-xs font-normal text-muted-foreground"
            >
              <Trans comment="分页每页行数标签">每页</Trans>
            </Label>
            <Select
              items={LIST_PAGE_SIZES.map((size) => ({
                label: String(size),
                value: String(size),
              }))}
              value={String(pageSize)}
              onValueChange={(value) => {
                if (value) onPageSizeChange(Number(value));
              }}
            >
              <SelectTrigger
                id={id}
                size="sm"
                className="w-16 tabular-nums"
                aria-label={t({
                  comment: "分页每页行数选择框",
                  message: "每页行数",
                })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent side="top">
                <SelectGroup>
                  {LIST_PAGE_SIZES.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
      {paginated ? (
        <Pagination
          // 原语默认 mx-auto w-full justify-center 是整块居中的示例形态；
          // 底栏里页码收成内容宽度、左外边距吃掉余量，贴齐右缘（换行后也是）。
          className="mr-0 w-auto"
          aria-label={t`${label}列表的分页导航`}
        >
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                disabled={page === 0}
                onClick={() => onPageChange(page - 1)}
              >
                <span className="@max-[639px]:sr-only">
                  <Trans comment="分页上一页按钮">上一页</Trans>
                </span>
              </PaginationPrevious>
            </PaginationItem>
            {pageList(page, pageCount).map(({ key, page: target }) =>
              target === undefined ? (
                <PaginationItem key={key}>
                  <PaginationEllipsis />
                </PaginationItem>
              ) : (
                <PaginationItem key={key}>
                  <PaginationPage
                    page={target + 1}
                    isActive={target === page}
                    aria-label={t`第 ${target + 1} 页`}
                    onClick={() => onPageChange(target)}
                  />
                </PaginationItem>
              ),
            )}
            <PaginationItem>
              <PaginationNext
                disabled={page >= pageCount - 1}
                onClick={() => onPageChange(page + 1)}
              >
                <span className="@max-[639px]:sr-only">
                  <Trans comment="分页下一页按钮">下一页</Trans>
                </span>
              </PaginationNext>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      ) : null}
    </div>
  );
}

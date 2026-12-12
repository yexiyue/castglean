import { useState } from "react";
import { useWorkspaceState } from "@/lib/desktop-session";
import { LIST_PAGE_SIZES } from "@/lib/list-pagination";

/**
 * 资源列表的分页状态。页长按页面（scope）保存在工作区状态里；
 * 页码在渲染期跟随筛选条件（resetKey）与页长变化回到第一页，不写重置副作用。
 */
export function useListPagination({
  scope,
  total,
  resetKey,
}: {
  /** 页长所属的页面，例如 "voices" 或 "models"。 */
  scope: string;
  total: number;
  /** 筛选条件的摘要（搜索词、模型筛选等），变化即回到第一页。 */
  resetKey?: string;
}) {
  const [storedSize, setPageSize] = useWorkspaceState<number>(
    scope,
    "rowsPerPage",
    LIST_PAGE_SIZES[0],
  );
  const pageSize = (LIST_PAGE_SIZES as readonly number[]).includes(storedSize)
    ? storedSize
    : LIST_PAGE_SIZES[0];
  const [pager, setPager] = useState<{
    key: string | undefined;
    size: number;
    page: number;
  }>({ key: resetKey, size: pageSize, page: 0 });
  if (pager.key !== resetKey || pager.size !== pageSize)
    setPager({ key: resetKey, size: pageSize, page: 0 });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  // 条目减少后当前页可能越界，按剩余页数收敛。
  const page = Math.min(pager.page, pageCount - 1);
  const setPage = (next: number) =>
    setPager((previous) => ({
      ...previous,
      page: Math.min(Math.max(0, next), pageCount - 1),
    }));
  return {
    page,
    pageCount,
    pageSize,
    setPage,
    setPageSize,
    slice: <T>(items: T[]) =>
      items.slice(page * pageSize, (page + 1) * pageSize),
  };
}

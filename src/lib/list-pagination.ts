/** 资源列表的页长选项，底栏「每页」下拉共用。 */
export const LIST_PAGE_SIZES = [20, 50, 100] as const;

export type PageToken = { key: string; page?: number };

/**
 * 收敛页码：首页、末页、当前页及前后各一页始终显示，其余以省略号示意。
 * 与 MUI Pagination 的默认窗口一致（boundaryCount 1、siblingCount 1），
 * 首页与末页从不被截断。
 */
export function pageList(page: number, pageCount: number): PageToken[] {
  const last = Math.max(0, pageCount - 1);
  const current = Math.min(Math.max(0, page), last);
  const pages = [...new Set([0, last, current - 1, current, current + 1])]
    .filter((candidate) => candidate >= 0 && candidate <= last)
    .sort((a, b) => a - b);
  const tokens: PageToken[] = [];
  pages.forEach((target, index) => {
    if (index > 0 && target - pages[index - 1] > 1)
      tokens.push({ key: `gap-${pages[index - 1]}` });
    tokens.push({ key: `page-${target}`, page: target });
  });
  return tokens;
}

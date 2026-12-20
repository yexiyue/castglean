import type { ReactNode } from "react";
import type { LocalProjectListItem } from "@/lib/bindings";

/** 书名首字作为卡片标识；标题为空时退到一个中性点。 */
function titleInitial(title: string) {
  return Array.from(title.trim())[0] || "·";
}

/**
 * 工程卡片的标识与标题区：首字标识块 + 标题 + 章数或续导提示。
 * 卡片本身是链接，这里只负责内容。
 */
export function ProjectCardContent({
  project,
  hint,
}: {
  project: LocalProjectListItem;
  hint: ReactNode;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className="relative grid h-14 w-11 shrink-0 place-items-center rounded-sm bg-muted pl-1 text-lg font-medium text-foreground ring-1 ring-foreground/10 ring-inset before:absolute before:inset-y-0 before:left-1 before:w-px before:bg-foreground/10"
      >
        {titleInitial(project.title)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold" title={project.title}>
          {project.title}
        </span>
        <span className="mt-1 block truncate text-xs text-muted-foreground tabular-nums">
          {hint}
        </span>
        {project.description ? (
          <span className="mt-1 block truncate text-xs text-muted-foreground">
            {project.description}
          </span>
        ) : null}
      </span>
    </>
  );
}

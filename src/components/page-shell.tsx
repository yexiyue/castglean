import { type ReactNode, useId } from "react";
import { LibrarySidebar } from "@/components/library-sidebar";
import { ProjectSearch } from "@/components/projects/project-search";
import { useWorkspaceChrome } from "@/components/workspace-chrome";
import { cn } from "@/lib/utils";

/** One contextual bar; collection navigation replaces a repeated page title. */
export function PageShell({
  active,
  projectSwitcher = true,
  title,
  description,
  navigation,
  actions,
  fill = false,
  headerAlign = "full",
  children,
}: {
  /** 导入等流程页不属于任何目的地，缺省时侧栏无选中项。 */
  active?: "projects" | "voices" | "models";
  /** 书架不显示已打开工程切换（2026-12-08 用户决定）；工程未找到页仍可切换。 */
  projectSwitcher?: boolean;
  title: string;
  description: string;
  navigation?: ReactNode;
  actions?: ReactNode;
  /** fill 占满页头下的高度。传入 scroll 让该内容区负责滚动。 */
  fill?: boolean | "scroll";
  /** 居中流程页可将页头内部对齐到居中内容列，底边分隔线仍通栏。 */
  headerAlign?: "full" | "centered";
  children: ReactNode;
}) {
  const descriptionId = useId();
  const chrome = useWorkspaceChrome();
  const headerBarClass =
    "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2";
  const headerContent = (
    <>
      <h1
        className={navigation ? "sr-only" : "min-w-0 text-sm font-semibold"}
      >
        {title}
      </h1>
      {navigation && <div className="min-w-0">{navigation}</div>}
      <p id={descriptionId} className="sr-only">
        {description}
      </p>
      {(actions || active === "projects") && (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {active === "projects" && projectSwitcher && chrome?.projectSwitcher}
          {active === "projects" && <ProjectSearch />}
          {actions}
        </div>
      )}
    </>
  );
  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <LibrarySidebar active={active} />
      <main
        className={cn(
          "min-h-0 min-w-0 flex-1 workspace-surface",
          fill === "scroll" ? "overflow-hidden" : "overflow-y-auto",
          fill && "flex flex-col",
        )}
        aria-label={title}
        aria-describedby={descriptionId}
      >
        <header
          data-slot="page-heading"
          className={cn(
            "sticky top-0 z-10 flex min-h-12 shrink-0 border-b border-border bg-card",
            headerAlign === "full" && headerBarClass,
          )}
        >
          {headerAlign === "centered" ? (
            <div className={cn("mx-auto w-full max-w-4xl", headerBarClass)}>
              {headerContent}
            </div>
          ) : (
            headerContent
          )}
        </header>
        {fill ? (
          <div
            className={
              fill === "scroll"
                ? "min-h-0 flex-1 overflow-y-auto"
                : "flex min-h-0 flex-1 flex-col"
            }
          >
            {children}
          </div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}

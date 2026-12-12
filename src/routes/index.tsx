import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ActionFeedback } from "@/components/action-feedback";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  ArrowRightIcon,
  BookOpenIcon,
  BookPlusIcon,
  TrashIcon,
} from "@/components/icons";
import { FirstRunGuide } from "@/components/onboarding/first-run-guide";
import { PageShell } from "@/components/page-shell";
import { ContinueListening } from "@/components/projects/continue-listening";
import { DeleteBookDialog } from "@/components/projects/delete-book-dialog";
import { ProjectCardContent } from "@/components/projects/project-card";
import { ProjectFlowHint } from "@/components/projects/project-flow-hint";
import { ListRefreshing, ListResults } from "@/components/resource-list";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDragImport } from "@/hooks/use-drag-import";
import { firstRunStep } from "@/lib/first-run-step";
import { desktop, useLocalProjects } from "@/lib/local-projects";
import { useOnboardingState } from "@/lib/onboarding-state";

const bookActionClass =
  "flex min-h-20 min-w-0 flex-1 items-center gap-3 p-4 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring";

function HomePage() {
  const { t } = useLingui();
  const [deleting, setDeleting] = useState<{
    book: { id: string; title: string };
    opener: HTMLButtonElement;
  } | null>(null);
  const dragging = useDragImport((paths) => {
    if (!importing && paths.length) {
      openImport({ kind: "drop", paths });
    }
  });
  const {
    importRequest: importing,
    setImportRequest: openImport,
    projects,
    draft,
    loadError,
    reloadProjects,
    loading,
    hasProjectList,
  } = useLocalProjects();
  const {
    loading: appStateLoading,
    onboardingCompleted,
    completeOnboarding,
  } = useOnboardingState();
  const completed = projects.filter((project) => project.sourceCount > 0);
  const unfinished = projects.filter((project) => project.sourceCount === 0);
  const step = firstRunStep(projects);
  // 引导只在宿主未记录完成、且本地没有已出章节的工程时呈现。
  const showGuide =
    desktop &&
    !loading &&
    !loadError &&
    !appStateLoading &&
    onboardingCompleted === false &&
    step !== "done";
  const guideStep = step === "draft" ? "draft" : "new";
  // 引导指向的未完成工程：优先未导入的草案，其次已导入但还没有章节的工程。
  const guideDraftId =
    unfinished[0]?.id ??
    projects.find((project) => project.chapterCount === 0)?.id;
  const hasShelf = hasProjectList || projects.length > 0;
  const initialLoading = loading && !hasShelf;
  const loadingLabel = t`正在读取本地工程…`;
  const errorTitle = t`无法读取本地工程列表。`;
  const retry = (
    <Button size="sm" variant="outline" onClick={reloadProjects}>
      <Trans>重新读取</Trans>
    </Button>
  );
  return (
    <PageShell
      active="projects"
      projectSwitcher={false}
      actions={
        <>
          {loading && hasShelf ? (
            <ListRefreshing label={loadingLabel} />
          ) : loadError && hasShelf ? (
            <ActionFeedback message={errorTitle}>{retry}</ActionFeedback>
          ) : null}
          {/* 导入是书架唯一的新增入口：放在页头右侧，网格只呈现书籍。 */}
          <Button
            onClick={(event) =>
              openImport({ kind: "open" }, event.currentTarget)
            }
          >
            <BookPlusIcon data-icon="inline-start" />
            <Trans>导入小说</Trans>
          </Button>
        </>
      }
      fill="scroll"
      title={t({ comment: "首页书籍列表", message: "书架" })}
      description={
        desktop ? t`继续听书或导入小说。` : t`浏览器仅提供示例预览。`
      }
    >
      <div className="relative flex min-h-full w-full flex-col gap-5 p-5">
        {deleting && (
          <DeleteBookDialog
            book={deleting.book}
            opener={deleting.opener}
            onClose={() => setDeleting(null)}
          />
        )}
        {dragging && (
          <p
            role="status"
            className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-ring bg-background/90 text-sm font-medium"
          >
            <Trans>松开以导入小说</Trans>
          </p>
        )}
        {showGuide ? (
          <FirstRunGuide
            step={guideStep}
            draftId={guideDraftId}
            onSkip={() => void completeOnboarding()}
          />
        ) : null}

        {!desktop ? (
          // 浏览器模式整页只有引导：示例与快速上手入口已包含在引导内，
          // 不再重复渲染底部示例区块和首次使用链接。
          <div className="flex min-h-[60vh] items-center justify-center">
            <BrowserPreviewGuide
              summary={
                <Trans>
                  工程导入、分章诊断与章节制作需要读取本机文件和模型，请在桌面应用中使用。
                </Trans>
              }
            />
          </div>
        ) : (
          <ListResults
            scroll={false}
            className="gap-5"
            loadingLabel={initialLoading ? loadingLabel : undefined}
          >
            {initialLoading ? (
              <div className="grid project-card-columns gap-4">
                {[1, 2, 3, 4].map((card) => (
                  <div
                    key={card}
                    className="flex min-h-20 min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-4"
                  >
                    <Skeleton className="size-10 shrink-0" />
                    <div className="grid min-w-0 flex-1 gap-1.5">
                      <Skeleton className="h-4 w-28 max-w-full" />
                      <Skeleton className="h-3 w-16 max-w-full" />
                    </div>
                  </div>
                ))}
              </div>
            ) : loadError && !hasShelf ? (
              <AppState
                kind="error"
                title={errorTitle}
                actions={retry}
                className="min-h-0 py-8"
              />
            ) : (
              <>
                <ContinueListening projects={completed} />
                {projects.length > 0 && (
                  <section
                    aria-label={t({
                      comment: "已保存工程列表",
                      message: "工程",
                    })}
                    className="grid project-card-columns gap-4"
                  >
                    {projects.map((project) => (
                      <div
                        key={project.id}
                        className="relative flex min-w-0 items-center rounded-xl border border-border bg-card pr-2 transition-colors hover:border-ring/50 hover:bg-accent/40"
                      >
                        {project.sourceCount === 0 ? (
                          <button
                            data-bookshelf-book
                            type="button"
                            className={bookActionClass}
                            onClick={(event) =>
                              openImport(
                                { kind: "open", draft: project.id },
                                event.currentTarget,
                              )
                            }
                          >
                            <ProjectCardContent
                              project={project}
                              hint={<Trans>继续导入</Trans>}
                            />
                          </button>
                        ) : (
                          <Link
                            data-bookshelf-book
                            to="/project/$id"
                            params={{ id: project.id }}
                            className={bookActionClass}
                          >
                            <ProjectCardContent
                              project={project}
                              hint={
                                <Plural
                                  value={project.chapterCount}
                                  other="# 章"
                                />
                              }
                            />
                          </Link>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="relative text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          aria-label={t`删除《${project.title}》`}
                          onClick={(event) =>
                            setDeleting({
                              book: project,
                              opener: event.currentTarget,
                            })
                          }
                        >
                          <TrashIcon />
                        </Button>
                      </div>
                    ))}
                  </section>
                )}
                {projects.length === 0 && !showGuide ? (
                  // 导入入口在页头右侧，空态只说明下一步，不重复给同一个动作。
                  <AppState
                    icon={BookOpenIcon}
                    title={<Trans>还没有工程</Trans>}
                    description={
                      <>
                        <Trans>
                          点击右上角「导入小说」，或把 TXT
                          拖进窗口。导入后自动分章并保存在本机。
                        </Trans>
                        <ProjectFlowHint />
                      </>
                    }
                    className="min-h-0 py-8"
                    actions={
                      draft.title || draft.description ? (
                        // 恢复草稿是独立入口：页头的导入按钮不会带出未提交的标题。
                        <button
                          type="button"
                          onClick={(event) =>
                            openImport({ kind: "open" }, event.currentTarget)
                          }
                          className={buttonVariants()}
                        >
                          <Trans comment="继续尚未完成的章节导入">
                            继续导入草稿
                          </Trans>
                          <ArrowRightIcon data-icon="inline-end" />
                        </button>
                      ) : null
                    }
                  />
                ) : null}
              </>
            )}
          </ListResults>
        )}
      </div>
    </PageShell>
  );
}
export const Route = createFileRoute("/")({ component: HomePage });

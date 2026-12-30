import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ActionFeedback } from "@/components/action-feedback";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  ArrowRightIcon,
  BookOpenIcon,
  BookPlusIcon,
  TrashIcon,
} from "@/components/icons";
import { SetupWizard } from "@/components/onboarding/setup-wizard";
import { PageShell } from "@/components/page-shell";
import { ContinueListening } from "@/components/projects/continue-listening";
import { DeleteBookDialog } from "@/components/projects/delete-book-dialog";
import { ProjectCardContent } from "@/components/projects/project-card";
import { ListRefreshing, ListResults } from "@/components/resource-list";
import { Button, PlainButton } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDragImport } from "@/hooks/use-drag-import";
import {
  expectSetupDestination,
  setupDestinationVisible,
} from "@/lib/clone-destination";
import { desktop, useLocalProjects } from "@/lib/local-projects";
import { useOnboardingState } from "@/lib/onboarding-state";
import { captureAnalyticsEvent } from "@/lib/telemetry";

const bookActionClass =
  "flex min-h-20 min-w-0 flex-1 items-center gap-3 p-3 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring";

function HomePage() {
  const { t } = useLingui();
  const navigate = useNavigate();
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
    completing,
    completionFailed,
    reopened,
    telemetrySaving,
  } = useOnboardingState();
  const completed = projects.filter((project) => project.sourceCount > 0);
  // 引导在宿主未记录完成时呈现（含从设置中手动重新运行）。
  const showGuide =
    desktop &&
    !loading &&
    !loadError &&
    !appStateLoading &&
    onboardingCompleted === false;
  const hasShelf = hasProjectList || projects.length > 0;
  const [shelfChoice, setShelfChoice] = useState<
    "finish" | "enter_library" | null
  >(null);
  useEffect(() => {
    if (shelfChoice && onboardingCompleted && !loadError && !loading)
      setupDestinationVisible(shelfChoice);
  }, [shelfChoice, onboardingCompleted, loadError, loading]);
  const initialLoading = loading && !hasShelf;
  const loadingLabel = t`正在读取本地工程…`;
  const errorTitle = t`无法读取本地工程列表。`;
  const retry = (
    <Button size="sm" variant="outline" onClick={reloadProjects}>
      <Trans>重新读取</Trans>
    </Button>
  );
  if (showGuide) {
    return (
      <PageShell
        fill
        projectSwitcher={false}
        title={t({ comment: "初始设置向导页头标题", message: "初始设置" })}
        description={t`配置下载源、本地模型与在线 LLM。`}
        actions={
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={completing || telemetrySaving}
            onClick={async () => {
              if (await completeOnboarding()) {
                captureAnalyticsEvent("setup_skipped_all", {
                  first_run: !reopened,
                });
              }
            }}
          >
            <Trans>跳过全部</Trans>
          </Button>
        }
      >
        <SetupWizard
          firstRun={!reopened}
          pending={completing || telemetrySaving}
          failed={completionFailed}
          onComplete={completeOnboarding}
          onDestination={(action) => {
            expectSetupDestination(action, !reopened);
            if (action === "finish" || action === "enter_library")
              setShelfChoice(action);
            if (action === "import_first_book") openImport({ kind: "open" });
            if (action === "create_voice")
              void navigate({
                to: "/voices/clone",
                search: { entry: "setup" },
              });
            if (action === "official_voices")
              void navigate({
                to: "/voices",
                search: { catalog: true, library: "library" },
              });
          }}
        />
      </PageShell>
    );
  }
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
          {desktop && (
            <Button
              variant={projects.length ? "outline" : "default"}
              onClick={(event) =>
                openImport({ kind: "open" }, event.currentTarget)
              }
            >
              <BookPlusIcon data-icon="inline-start" />
              <Trans>导入小说</Trans>
            </Button>
          )}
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
              <div className="grid project-card-columns gap-x-4 gap-y-1">
                {[1, 2, 3, 4].map((card) => (
                  <div
                    key={card}
                    className="flex min-h-20 min-w-0 items-center gap-3 p-3"
                  >
                    <Skeleton className="h-14 w-11 shrink-0" />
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
                    className="grid project-card-columns gap-x-4 gap-y-1"
                  >
                    {projects.map((project) => (
                      <div
                        key={project.id}
                        className="group/book relative flex min-w-0 items-center rounded-lg pr-2 transition-colors focus-within:bg-accent/60 hover:bg-accent/60"
                      >
                        {project.sourceCount === 0 ? (
                          <PlainButton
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
                          </PlainButton>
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
                          className="relative text-muted-foreground group-focus-within/book:opacity-100 group-hover/book:opacity-100 hover:bg-destructive/10 hover:text-destructive [@media(hover:hover)]:opacity-0"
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
                      <Trans>
                        拖入 TXT，或从右上角导入小说。书籍保存在本机。
                      </Trans>
                    }
                    className="min-h-0 py-8"
                    actions={
                      draft.title || draft.description ? (
                        // 恢复草稿是独立入口：页头的导入按钮不会带出未提交的标题。
                        <Button
                          type="button"
                          onClick={(event) =>
                            openImport({ kind: "open" }, event.currentTarget)
                          }
                        >
                          <Trans comment="继续尚未完成的章节导入">
                            继续导入草稿
                          </Trans>
                          <ArrowRightIcon data-icon="inline-end" />
                        </Button>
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

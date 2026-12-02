import { ActionFeedback } from "@/components/action-feedback";
import { useState } from "react";
import { DeleteBookDialog } from "@/components/projects/delete-book-dialog";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, Link } from "@tanstack/react-router";

import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  ArrowRightIcon,
  BookOpenIcon,
  PlusIcon,
  TrashIcon,
} from "@/components/icons";
import { FirstRunGuide } from "@/components/onboarding/first-run-guide";
import { PageShell } from "@/components/page-shell";
import { ContinueListening } from "@/components/projects/continue-listening";
import { ProjectCardContent } from "@/components/projects/project-card";
import { ProjectFlowHint } from "@/components/projects/project-flow-hint";
import { Button, buttonVariants } from "@/components/ui/button";
import { useDragImport } from "@/hooks/use-drag-import";
import { firstRunStep } from "@/lib/first-run-step";
import { desktop, useLocalProjects } from "@/lib/local-projects";
import { useOnboardingState } from "@/lib/onboarding-state";
import { cn } from "@/lib/utils";

const bookActionClass =
  "flex min-h-20 min-w-0 flex-1 items-center gap-3 p-4 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring";

function HomePage() {
  const { t } = useLingui();
  const [deleting, setDeleting] = useState<{
    id: string;
    title: string;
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
  return (
    <PageShell
      active="projects"
      actions={
        loadError ? (
          <ActionFeedback message={t`无法读取本地工程列表。`}>
            <Button
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={reloadProjects}
            >
              <Trans>重新读取</Trans>
            </Button>
          </ActionFeedback>
        ) : loading ? (
          <span role="status" className="text-xs text-muted-foreground">
            <Trans>正在读取本地工程…</Trans>
          </span>
        ) : null
      }
      fill="scroll"
      title={t({ comment: "首页书籍列表", message: "书架" })}
      description={
        desktop ? t`继续听书或导入小说。` : t`浏览器仅提供示例预览。`
      }
    >
      <div className="relative mx-auto flex min-h-full w-full max-w-6xl flex-col gap-5 p-5">
        {deleting && (
          <DeleteBookDialog book={deleting} onClose={() => setDeleting(null)} />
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
          <>
            <ContinueListening projects={completed} />
            {/* 新建入口常驻网格第一格；工程少时它就是引导，多时与卡片同层可达。 */}
            <section
              aria-label={t({
                comment: "已保存工程列表",
                message: "工程",
              })}
              className="grid project-card-columns gap-4"
            >
              <button
                type="button"
                onClick={() => openImport({ kind: "choose" })}
                className={cn(
                  "flex min-h-20 items-center gap-3 rounded-xl border border-dashed border-border bg-card p-4 transition-colors outline-none hover:border-ring/50",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                )}
              >
                <span
                  aria-hidden="true"
                  className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                >
                  <PlusIcon className="size-5" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">
                    <Trans>导入小说</Trans>
                  </span>
                </span>
              </button>
              {projects.map((project) => (
                <div
                  key={project.id}
                  className="relative flex min-w-0 items-center rounded-xl border border-border bg-card pr-2 transition-colors hover:border-ring/50 hover:bg-accent/40"
                >
                  {project.sourceCount === 0 ? (
                    <button
                      type="button"
                      className={bookActionClass}
                      onClick={() =>
                        openImport({ kind: "format", draft: project.id })
                      }
                    >
                      <ProjectCardContent
                        project={project}
                        hint={<Trans>继续导入</Trans>}
                      />
                    </button>
                  ) : (
                    <Link
                      to="/project/$id"
                      params={{ id: project.id }}
                      className={bookActionClass}
                    >
                      <ProjectCardContent
                        project={project}
                        hint={
                          <Plural value={project.chapterCount} other="# 章" />
                        }
                      />
                    </Link>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="relative text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    aria-label={t`删除《${project.title}》`}
                    onClick={() => setDeleting(project)}
                  >
                    <TrashIcon />
                  </Button>
                </div>
              ))}
            </section>
            {!loading && !loadError && projects.length === 0 && !showGuide ? (
              // 新建入口已在网格第一格，空态只补充说明，不重复给同一个动作。
              <AppState
                icon={BookOpenIcon}
                title={<Trans>还没有工程</Trans>}
                description={
                  <>
                    <Trans>
                      导入 TXT 后自动分章并保存在本机，下次打开直接继续制作。
                    </Trans>
                    <ProjectFlowHint />
                  </>
                }
                className="min-h-0 py-8"
                actions={
                  draft.title || draft.description ? (
                    // 恢复草稿是独立入口：网格里的新建卡不会带出未提交的标题。
                    <button
                      type="button"
                      onClick={() => openImport({ kind: "format" })}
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
      </div>
    </PageShell>
  );
}
export const Route = createFileRoute("/")({ component: HomePage });

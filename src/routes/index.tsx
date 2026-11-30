import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowRightIcon, BookOpenIcon, PlusIcon } from "lucide-react";

import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import { FirstRunGuide } from "@/components/onboarding/first-run-guide";
import { PageShell } from "@/components/page-shell";
import { ContinueListening } from "@/components/projects/continue-listening";
import { ProjectCardContent } from "@/components/projects/project-card";
import { ProjectFlowHint } from "@/components/projects/project-flow-hint";
import { buttonVariants } from "@/components/ui/button";
import { useDragImport } from "@/hooks/use-drag-import";
import { firstRunStep } from "@/lib/first-run-step";
import { openImport } from "@/lib/import-intent";
import { desktop, useLocalProjects } from "@/lib/local-projects";
import { useOnboardingState } from "@/lib/onboarding-state";
import { cn } from "@/lib/utils";

function HomePage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const dragging = useDragImport((paths) => {
    if (paths.length) {
      openImport({ kind: "drop", paths });
      void navigate({ to: "/new" });
    }
  });
  const { projects, draft, loadError, loading } = useLocalProjects();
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
      fill="scroll"
      title={t({ comment: "首页书籍列表", message: "书架" })}
      description={
        desktop ? t`继续听书或导入小说。` : t`浏览器仅提供示例预览。`
      }
    >
      <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-5 p-5">
        {dragging && (
          <p role="status">
            <Trans>松开以导入小说</Trans>
          </p>
        )}
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            <Trans>正在读取本地工程…</Trans>
          </p>
        ) : null}
        {loadError ? (
          <p role="alert" className="text-sm text-destructive">
            <Trans>无法读取恢复草案，原记录已保留。</Trans>
          </p>
        ) : null}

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
              <Link
                to="/new"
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
              </Link>
              {unfinished.map((project) => (
                <Link
                  key={project.id}
                  to="/new"
                  search={{ draft: project.id }}
                  className={cn(
                    "flex min-h-20 items-center gap-3 rounded-xl border border-border bg-card p-4 transition-colors outline-none hover:border-ring/50",
                    "focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                >
                  <ProjectCardContent
                    project={project}
                    hint={
                      <>
                        <Trans comment="重新打开未另存的导入草案">
                          继续导入
                        </Trans>
                        <ArrowRightIcon className="ml-1 inline size-3.5" />
                      </>
                    }
                  />
                </Link>
              ))}
              {completed.map((project) => (
                <Link
                  key={project.id}
                  to="/project/$id"
                  params={{ id: project.id }}
                  className={cn(
                    "flex min-h-20 items-center gap-3 rounded-xl border border-border bg-card p-4 transition-colors outline-none hover:border-ring/50",
                    "focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                >
                  <ProjectCardContent
                    project={project}
                    hint={
                      <Plural
                        value={project.chapterCount}
                        other="# 章"
                        comment="工程中的章节数量"
                      />
                    }
                  />
                </Link>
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
                    <Link to="/new" className={buttonVariants()}>
                      <Trans comment="继续尚未完成的章节导入">
                        继续导入草稿
                      </Trans>
                      <ArrowRightIcon data-icon="inline-end" />
                    </Link>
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

import { useLocalProjects } from "@/lib/local-projects";
import { Trans, useLingui } from "@lingui/react/macro";

import { ArrowRightIcon, BookOpenIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { FirstRunStep } from "@/lib/first-run-step";

/**
 * 首次使用引导层：只把用户带到「看到章节列表」这一步。
 * 不阻断导航，不呈现伪造的进度或成功状态。
 */
export function FirstRunGuide({
  step,
  draftId,
  onSkip,
}: {
  step: Exclude<FirstRunStep, "done">;
  draftId?: string;
  onSkip: () => void;
}) {
  const { setImportRequest: openImport } = useLocalProjects();
  const { t } = useLingui();
  const continueDraft = step === "draft" ? draftId : undefined;
  return (
    <section
      aria-label={t({ comment: "首次使用引导层", message: "首次使用引导" })}
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground"
        >
          <BookOpenIcon className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">
            <Trans comment="首次使用引导标题">开始第一本书</Trans>
          </h2>
          <p className="mt-1 max-w-xl text-sm leading-6 text-muted-foreground">
            {step === "draft" ? (
              <Trans comment="首次使用引导：已有未完成草案">
                继续导入后，打开第一章即可开始听。
              </Trans>
            ) : (
              <Trans comment="首次使用引导：还没有工程">
                导入 TXT 小说，打开第一章开始听。
              </Trans>
            )}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={(event) =>
            openImport(
              continueDraft
                ? { kind: "open", draft: continueDraft }
                : { kind: "open" },
              event.currentTarget,
            )
          }
        >
          {continueDraft ? (
            <Trans comment="首次使用引导：继续未完成的导入">继续导入</Trans>
          ) : (
            <Trans comment="首次使用引导：创建第一个工程">导入小说</Trans>
          )}
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
        <Button variant="ghost" onClick={onSkip}>
          <Trans comment="首次使用引导：跳过引导">跳过</Trans>
        </Button>
      </div>
    </section>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { BookOpenIcon, BookPlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { FirstRunStep } from "@/lib/first-run-step";
import { useLocalProjects } from "@/lib/local-projects";
import { cn } from "@/lib/utils";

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
  const draft = step === "draft" && draftId;
  return (
    <section
      aria-label={t({ comment: "首次使用引导层", message: "首次使用引导" })}
      className={cn(
        "flex items-center gap-5",
        draft
          ? "flex-wrap border-b pb-5"
          : "min-h-64 flex-1 flex-col justify-center py-12 text-center",
      )}
    >
      {!draft && <BookOpenIcon aria-hidden="true" className="size-9 text-muted-foreground" />}
      <div className="min-w-0">
        <h2 className="text-lg font-semibold">
          <Trans comment="首次使用引导标题">开始第一本书</Trans>
        </h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          {draft ? (
            <Trans>继续上次的导入，完成后就能开始听。</Trans>
          ) : (
            <Trans>把 TXT 拖到这里，自动分章并保存在本机。</Trans>
          )}
        </p>
      </div>
      <div className={cn("flex items-center gap-2",draft && "ml-auto")}>
        <Button size="lg"
          onClick={(event) =>
            openImport(
              draft ? { kind: "open", draft } : { kind: "open" },
              event.currentTarget,
            )
          }
        >
          <BookPlusIcon data-icon="inline-start" />
          {draft ? (
            <Trans comment="首次使用引导：继续未完成的导入">继续导入</Trans>
          ) : (
            <Trans>导入小说</Trans>
          )}
        </Button>
        <Button variant="ghost" className="text-muted-foreground" onClick={onSkip}>
          <Trans comment="首次使用引导：跳过引导">跳过</Trans>
        </Button>
      </div>
    </section>
  );
}

import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ErrorState } from "@/components/assistant-ui/elements/error-state";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import type { DomainToolContextValue } from "@/components/assistant-ui/tools/domain-tool-context";
import {
  BookOpenIcon,
  CheckIcon,
  RefreshCwIcon,
  TrashIcon,
  UserRoundCheckIcon,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  type Candidate_Serialize,
  commands,
  type ResultReference,
} from "@/lib/bindings";

type ResultState =
  | { kind: "reading" | "failed" }
  | {
      kind: "published";
      counts: {
        chapterId: string;
        segments: number;
        speakers: number;
        fallback: number;
      } | null;
      countsReadFailed: boolean;
    }
  | { kind: "candidate"; candidate: Candidate_Serialize };

const subscribeInert = () => () => {};
const emptyVersion = () => 0;

export function AnalysisResultSurface({
  reference,
  context,
  showCompletionMessage = false,
}: {
  reference: ResultReference;
  context: DomainToolContextValue;
  showCompletionMessage?: boolean;
}) {
  const { t } = useLingui();
  const {
    projectId,
    candidateOperations: operations,
    onAnalysisSaved,
  } = context;
  const [result, setResult] = useState<ResultState>({ kind: "reading" });
  const [revision, setRevision] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [prepareFailed, setPrepareFailed] = useState(false);
  const key = JSON.stringify([projectId, reference.id]);
  useSyncExternalStore(
    operations?.subscribe ?? subscribeInert,
    operations?.snapshot ?? emptyVersion,
    operations?.snapshot ?? emptyVersion,
  );
  const operation = operations?.entries.get(key);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Revalidate mutable results on workspace changes and explicit reload.
  useEffect(() => {
    let live = true;
    setResult({ kind: "reading" });
    async function read(): Promise<ResultState> {
      try {
        const candidate = await commands.chapterAnalysisCandidate(
          projectId,
          reference.id,
        );
        return { kind: "candidate", candidate };
      } catch (error) {
        if (error !== "not_found") throw error;
        const target = await commands.chapterAnalysisResultTarget(
          projectId,
          reference.id,
        );
        const snapshot = await commands
          .chapterAnalysisSnapshot(projectId, target.chapterId)
          .catch(() => null);
        return {
          kind: "published",
          countsReadFailed: snapshot === null,
          counts:
            snapshot?.versionId === reference.id && !snapshot.stale
              ? {
                  segments: snapshot.segmentCount,
                  chapterId: target.chapterId,
                  speakers: snapshot.speakerCount,
                  fallback: snapshot.fallbackCount,
                }
              : null,
        };
      }
    }
    void read()
      .then((value) => {
        if (live) setResult(value);
      })
      .catch(() => {
        if (live) setResult({ kind: "failed" });
      });
    return () => {
      live = false;
    };
  }, [projectId, reference.id, revision, context.version]);

  const candidate = result.kind === "candidate" ? result.candidate : null;
  const selected =
    candidate?.differences
      .filter((item) => !item.conflict)
      .map((item) => item.id) ?? [];
  const busy = preparing || !!operation?.inFlight;

  async function refreshSaved() {
    if (onAnalysisSaved) await onAnalysisSaved();
    const next = await commands.chapterAnalysisCandidate(
      projectId,
      reference.id,
    );
    setResult({ kind: "candidate", candidate: next });
  }

  async function submit(discard: boolean) {
    if (!operations || !candidate || operations.entries.has(key) || busy)
      return;
    setPreparing(true);
    setPrepareFailed(false);
    try {
      const expectedRevision =
        discard && candidate.stale
          ? (
              await commands.chapterAnalysisSnapshot(
                projectId,
                candidate.chapterId,
              )
            ).revision
          : candidate.baseRevision;
      if (operations.entries.has(key)) return;
      const request = {
        projectId,
        chapterId: candidate.chapterId,
        candidateId: candidate.id,
        commandId: crypto.randomUUID(),
        revision: expectedRevision,
        selected: discard ? null : selected,
        conflicts: [],
        phase: "write" as const,
        inFlight: false,
        rejected: false,
        failed: false,
      };
      operations.entries.set(key, request);
      await operations.process(key, request, refreshSaved);
    } catch {
      setPrepareFailed(true);
    } finally {
      setPreparing(false);
    }
  }

  function candidateDetail(value: Candidate_Serialize): string | null {
    if (value.status === "applied" || value.status === "discarded") return null;
    if (value.sourceChanged)
      return t`章节来源已变化，请重新分析或打开检查器核对。`;
    if (value.stale) return t`归属候选已过期，请重新分析。`;
    return t`候选待采用 · 覆盖 ${value.differences.length} 处归属`;
  }
  const candidateDetailText = candidate ? candidateDetail(candidate) : null;
  const statusBadge =
    result.kind === "published"
      ? { label: t`已保存`, variant: "secondary" as const }
      : candidate
        ? candidate.status === "applied"
          ? { label: t`已采用`, variant: "secondary" as const }
          : candidate.status === "discarded"
            ? { label: t`已放弃`, variant: "outline" as const, muted: true }
            : candidate.sourceChanged || candidate.stale
              ? { label: t`已过期`, variant: "warning" as const }
              : { label: t`待采用`, variant: "outline" as const }
        : null;
  const canDecideCandidate =
    candidate?.status === "pending" && !operation && !!operations;
  const listen =
    result.kind === "published" &&
    result.counts &&
    result.counts.chapterId === context.listen?.chapterId &&
    reference.id === context.listen.versionId
      ? context.listen
      : null;
  const showFooter = !!context.onReview || canDecideCandidate || !!listen;
  const reviewLabel = t({
    message: "查看归属",
    comment:
      "Open the saved speaker assignments or attribution candidate in the chapter reader.",
  });

  return (
    <div data-analysis-review-card={reference.id} className="space-y-3">
      {result.kind === "reading" && (
        <p role="status" className="py-1 text-xs text-muted-foreground">
          <Trans>正在读取分析结果状态…</Trans>
        </p>
      )}
      {showCompletionMessage && (result.kind === "published" || candidate) && (
        <p className="text-sm">
          {candidate ? (
            <Trans comment="Assistant reply after creating a separate chapter attribution candidate.">
              我已生成本章的归属候选，可以打开原文核对差异。
            </Trans>
          ) : (
            <Trans comment="Assistant reply after saving chapter attribution to the workbench.">
              已保存本章角色归属。
            </Trans>
          )}
        </p>
      )}
      {(result.kind !== "reading" || context.onReview) && (
        <Card size="sm" variant="muted">
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5 font-semibold">
              <UserRoundCheckIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <Trans>角色归属</Trans>
            </CardTitle>
            {statusBadge && (
              <CardAction>
                <Badge
                  role="status"
                  variant={statusBadge.variant}
                  className={
                    statusBadge.muted ? "text-muted-foreground" : undefined
                  }
                >
                  {statusBadge.label}
                </Badge>
              </CardAction>
            )}
          </CardHeader>
          <CardContent className="space-y-2.5">
            {listen?.issue && (
              <p role="alert" className="text-xs text-destructive">
                {listen.issue}
              </p>
            )}
            {result.kind === "published" && result.counts && (
              <p className="text-xs text-muted-foreground tabular-nums">
                <Plural
                  value={result.counts.speakers}
                  one="已识别 # 个角色"
                  other="已识别 # 个角色"
                />
                {" · "}
                <Plural
                  value={result.counts.segments}
                  one="已标注 # 个片段"
                  other="已标注 # 个片段"
                />
                {result.counts.fallback > 0 && (
                  <>
                    {" · "}
                    <Plural
                      value={result.counts.fallback}
                      one="# 处由旁白代读"
                      other="# 处由旁白代读"
                    />
                  </>
                )}
              </p>
            )}
            {result.kind === "published" &&
              reference.notice === "manual_attribution_updated" && (
                <p role="status" className="py-1 text-xs text-muted-foreground">
                  <Trans>
                    章节分析已保存，本次更新了已有人工归属，可撤回。
                  </Trans>
                </p>
              )}
            {(result.kind === "failed" ||
              (result.kind === "published" && result.countsReadFailed) ||
              prepareFailed) && (
              <ErrorState
                title={t`分析结果读取未完成，已有内容可能过时。`}
                retryLabel={t`重新读取`}
                onRetry={() => {
                  setPrepareFailed(false);
                  setRevision((value) => value + 1);
                }}
              />
            )}
            {candidateDetailText && (
              <p
                className={
                  candidate?.sourceChanged || candidate?.stale
                    ? "text-xs text-warning-foreground"
                    : "text-xs text-muted-foreground tabular-nums"
                }
              >
                {candidateDetailText}
              </p>
            )}
            {operation?.failed && operations && (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-xs text-destructive">
                  {operation.phase === "read" ? (
                    <Trans>操作已保存，结果读取失败。</Trans>
                  ) : operation.rejected ? (
                    <Trans>操作未保存，请刷新后重试。已有结果保留。</Trans>
                  ) : (
                    <Trans>操作结果尚未确认，所选范围已保留。</Trans>
                  )}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (operation.rejected && operation.phase === "write") {
                      operations.entries.delete(key);
                      operations.notify();
                      setRevision((value) => value + 1);
                      return;
                    }
                    void operations.process(key, operation, refreshSaved);
                  }}
                >
                  {operation.rejected || operation.phase === "read"
                    ? t`重新读取结果`
                    : t`重试原操作`}
                </Button>
              </div>
            )}
          </CardContent>
          {showFooter && (
            <CardFooter className="flex-wrap justify-between gap-2 border-border/50 bg-background/55 py-2">
              {canDecideCandidate && candidate ? (
                <>
                  <div className="flex items-center gap-1">
                    {context.onReview && (
                      <TooltipIconButton
                        tooltip={reviewLabel}
                        side="top"
                        className="size-7 text-muted-foreground hover:text-foreground"
                        onClick={(event) =>
                          context.onReview?.(reference, event.currentTarget)
                        }
                      >
                        <BookOpenIcon className="size-3.5" />
                      </TooltipIconButton>
                    )}
                    {context.onReanalyze && (
                      <TooltipIconButton
                        tooltip={t`重新分析`}
                        side="top"
                        className="size-7 text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          context.onReanalyze?.(candidate.chapterId)
                        }
                      >
                        <RefreshCwIcon className="size-3.5" />
                      </TooltipIconButton>
                    )}
                    <TooltipIconButton
                      tooltip={t`放弃候选`}
                      side="top"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      disabled={busy || prepareFailed}
                      onClick={() => void submit(true)}
                    >
                      <TrashIcon className="size-3.5" />
                    </TooltipIconButton>
                  </div>
                  <Button
                    size="sm"
                    disabled={
                      busy ||
                      prepareFailed ||
                      candidate.stale ||
                      candidate.sourceChanged ||
                      !selected.length
                    }
                    onClick={() => void submit(false)}
                  >
                    <CheckIcon data-icon="inline-start" />
                    <Trans>采用候选</Trans>
                  </Button>
                </>
              ) : context.onReview ? (
                <Button
                  size="sm"
                  className={listen ? undefined : "ml-auto"}
                  variant={listen ? "ghost" : "outline"}
                  onClick={(event) =>
                    context.onReview?.(reference, event.currentTarget)
                  }
                >
                  <BookOpenIcon data-icon="inline-start" />
                  {reviewLabel}
                </Button>
              ) : null}
              {listen && (
                <Button
                  size="sm"
                  disabled={listen.disabled}
                  onClick={listen.start}
                >
                  {listen.label}
                </Button>
              )}
            </CardFooter>
          )}
        </Card>
      )}
    </div>
  );
}

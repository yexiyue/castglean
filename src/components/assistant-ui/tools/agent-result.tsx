import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useContext, useEffect, useState } from "react";
import {
  DomainToolContext,
  type DomainToolContextValue,
} from "@/components/assistant-ui/tools/domain-tool-context";
import { AnalysisResultSurface } from "@/components/assistant-ui/tools/result-surfaces/analysis-result";
import { CastingResultSurface } from "@/components/assistant-ui/tools/result-surfaces/casting-result";
import { SplitResultSurface } from "@/components/assistant-ui/tools/result-surfaces/split-result";
import { BatchResult } from "@/components/listening/batch-progress";
import { Button } from "@/components/ui/button";
import {
  commands,
  type ProposalInfo_Serialize,
  type ResultReference,
} from "@/lib/bindings";

const labels = {
  pending: msg`待审阅`,
  adopted: msg`已采用`,
  applied: msg`已采用`,
  discarded: msg`已放弃`,
  stale: msg`已失效`,
  published: msg`初稿已保存`,
  saved: msg`建议已保存`,
  unknown: msg`状态未知`,
};

function candidateStatus(status: string, stale: boolean): string {
  // Applicability to the old baseline does not erase a completed human decision.
  return status === "pending" && stale ? "stale" : status;
}

/**
 * Typed result rendering. Supported kinds dispatch to their in-card domain
 * surface; anything else falls back to the generic status line so unknown
 * result types stay safe summaries, never arbitrary render instructions.
 */
export function AgentResult({
  projectId,
  reference,
  onReview,
  version,
  showSummary = true,
}: {
  projectId: string;
  version?: string;
  showSummary?: boolean;
  reference: ResultReference;
  onReview?: DomainToolContextValue["onReview"];
}) {
  const context = useContext(DomainToolContext);
  if (reference.kind === "listening_batch")
    return <BatchResult projectId={projectId} batchId={reference.id} />;
  if (reference.kind === "casting_suggestion" && context) {
    return <CastingResultSurface reference={reference} context={context} />;
  }
  if (reference.kind === "chapter_split_proposal" && context) {
    return <SplitResultSurface reference={reference} context={context} />;
  }
  if (reference.kind === "chapter_analysis" && context) {
    return <AnalysisResultSurface reference={reference} context={context} />;
  }
  return (
    <AgentResultStatus
      projectId={projectId}
      reference={reference}
      onReview={onReview}
      version={version}
      showSummary={showSummary}
    />
  );
}

/** Mutable adoption state is queried from the owning domain, never inferred from run success. */
export function AgentResultStatus({
  projectId,
  reference,
  onReview,
  version,
  showSummary = true,
}: {
  projectId: string;
  version?: string;
  showSummary?: boolean;
  reference: ResultReference;
  onReview?: DomainToolContextValue["onReview"];
}) {
  const { i18n } = useLingui();
  const [status, setStatus] = useState<keyof typeof labels | null>(null);
  const [proposal, setProposal] = useState<ProposalInfo_Serialize | null>(null);
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const supported = [
    "chapter_analysis",
    "chapter_split_proposal",
    "casting_suggestion",
  ].includes(reference.kind);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Read-again and workspace return revalidate mutable domain state.
  useEffect(() => {
    let live = true;
    setFailed(false);
    setReading(true);
    async function read() {
      if (reference.kind === "chapter_split_proposal") {
        const proposal = await commands.splitProposal(reference.id);
        if (proposal.projectId !== projectId) throw new Error("wrong_project");
        if (live) setProposal(proposal);
        return candidateStatus(proposal.status, proposal.stale);
      }
      if (reference.kind === "chapter_analysis") {
        await commands.chapterAnalysisResultTarget(projectId, reference.id);
        try {
          const candidate = await commands.chapterAnalysisCandidate(
            projectId,
            reference.id,
          );
          return candidateStatus(
            candidate.status,
            candidate.stale || candidate.sourceChanged,
          );
        } catch (error) {
          if (error === "not_found") return "published";
          throw error;
        }
      }
      if (reference.kind === "casting_suggestion") {
        const suggestion = await commands.voiceBindingSuggestion(
          projectId,
          reference.id,
        );
        if (!suggestion) throw new Error("not_found");
        return suggestion.charactersStale || suggestion.catalogStale
          ? "stale"
          : "saved";
      }
      return "unknown";
    }
    if (supported)
      void read()
        .then((value) => {
          if (live)
            setStatus(
              value in labels ? (value as keyof typeof labels) : "unknown",
            );
        })
        .catch(() => {
          if (live) setFailed(true);
        })
        .finally(() => {
          if (live) setReading(false);
        });
    return () => {
      live = false;
    };
  }, [projectId, reference.id, reference.kind, supported, revision, version]);
  const details = (
    <div className="space-y-1 text-xs">
      {showSummary && reference.kind !== "chapter_split_proposal" ? (
        <p className="wrap-anywhere">
          {reference.notice === "manual_attribution_updated" ? (
            <Trans>章节分析已保存，本次更新了已有人工归属，可撤回。</Trans>
          ) : (
            reference.summary
          )}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-muted-foreground">
          {i18n._(labels[status])}
        </p>
      ) : null}
      {proposal ? (
        <p className="text-muted-foreground">
          <Trans>
            {proposal.content.chapters.length} 章 · 新增{" "}
            {proposal.content.addedLines.length} · 移除{" "}
            {proposal.content.removedLines.length}
          </Trans>
        </p>
      ) : null}
      {reading && supported && !status ? (
        <p role="status" className="text-muted-foreground">
          <Trans>正在读取结果状态…</Trans>
        </p>
      ) : null}
      {failed ? (
        <p role="alert">
          <Trans>结果状态读取未完成，已有内容可能过时。</Trans>
        </p>
      ) : null}
      {failed ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setRevision((value) => value + 1)}
        >
          <Trans>重新读取结果</Trans>
        </Button>
      ) : supported && onReview ? (
        <Button
          size="sm"
          variant="outline"
          disabled={reading || status === null}
          onClick={(event) => onReview(reference, event.currentTarget)}
        >
          <Trans>查看结果与审阅状态</Trans>
        </Button>
      ) : null}
    </div>
  );
  return details;
}

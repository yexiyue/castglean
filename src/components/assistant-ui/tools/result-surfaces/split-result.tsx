import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ErrorState } from "@/components/assistant-ui/elements/error-state";
import type { DomainToolContextValue } from "@/components/assistant-ui/tools/domain-tool-context";
import { StructureRecovery } from "@/components/chapter-structure/recovery";
import { FileSplitIcon, TrashIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  commands,
  type ProposalInfo_Serialize,
  type ResultReference,
} from "@/lib/bindings";
import { AssistantResult, ResultActions, ResultMenu } from "./result";

/**
 * In-card split proposal: the difference summary plus whole-proposal
 * adopt/discard through the same host registry the review dialog uses; the
 * dialog stays the surface for boundary-level adjustment.
 */
export function SplitResultSurface({
  reference,
  context,
}: {
  reference: ResultReference;
  context: DomainToolContextValue;
}) {
  const { t } = useLingui();
  const operations = context.structureOperations;
  const operation = useSyncExternalStore(
    operations?.subscribe ?? (() => () => {}),
    operations?.snapshot ?? (() => null),
    operations?.snapshot ?? (() => null),
  );
  const recoverInCard =
    operation?.request.kind === "proposal" &&
    operation.request.proposalId === reference.id &&
    operation.request.surface === "assistant";
  const [proposal, setProposal] = useState<ProposalInfo_Serialize | null>(null);
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [confirming, setConfirming] = useState(false);
  // Re-read the proposal after the shared structure operation completes.
  useEffect(() => {
    if (
      operation?.phase !== "done" ||
      operation.request.kind !== "proposal" ||
      operation.request.proposalId !== reference.id ||
      !operation.snapshot
    )
      return;
    setConfirming(false);
    setRevision((value) => value + 1);
  }, [operation, reference.id]);
  // Revision and version bumps must re-read mutable proposal status.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revalidate status when the project changes or the user reloads.
  useEffect(() => {
    let live = true;
    setFailed(false);
    setReading(true);
    void commands
      .splitProposal(reference.id)
      .then((value) => {
        if (!live) return;
        if (value.projectId !== context.projectId)
          throw new Error("wrong_project");
        setProposal(value);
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
  }, [context.projectId, reference.id, revision, context.version]);
  const stale =
    !!proposal &&
    (proposal.stale || proposal.baseRevision !== context.projectRevision);
  const status = proposal
    ? proposal.status === "adopted"
      ? t`已采用`
      : proposal.status === "discarded"
        ? t`已放弃`
        : stale
          ? t`已过期`
          : t`待审阅`
    : undefined;
  const canDecide = proposal?.status === "pending" && !stale && !!operations;
  const addedCount = proposal?.content.addedLines.length ?? 0;
  const removedCount = proposal?.content.removedLines.length ?? 0;
  const showFooter = canDecide || !!context.onReview;
  return (
    <AssistantResult
      data-split-review-card={reference.id}
      title={t`分章建议`}
      icon={FileSplitIcon}
      status={status}
      warning={stale && proposal?.status === "pending"}
      action={
        canDecide &&
        !confirming && (
          <ResultMenu>
            <DropdownMenuItem
              variant="destructive"
              disabled={!!operation || reading || failed}
              onClick={() => decide("discard")}
            >
              <TrashIcon />
              <Trans>放弃</Trans>
            </DropdownMenuItem>
          </ResultMenu>
        )
      }
    >
      <div className="space-y-2 empty:hidden">
        {reading && !proposal ? (
          <p role="status" className="py-1 text-xs text-muted-foreground">
            <Trans>正在读取分章方案…</Trans>
          </p>
        ) : null}
        {failed ? (
          <ErrorState
            title={t`分章方案读取未完成，已有内容可能过时。`}
            retryLabel={t`重新读取`}
            retrying={reading}
            onRetry={() => setRevision((value) => value + 1)}
          />
        ) : null}
        {recoverInCard && operations && context.onStructureChange && (
          <StructureRecovery
            operations={operations}
            onRead={context.onStructureChange}
          />
        )}
        {proposal ? (
          <>
            <p className="text-sm wrap-anywhere text-muted-foreground tabular-nums">
              <Trans>共 {proposal.content.chapters.length} 章</Trans>
              {addedCount > 0 && <Trans> · 新增 {addedCount}</Trans>}
              {removedCount > 0 && <Trans> · 移除 {removedCount}</Trans>}
            </p>
            {proposal.status === "pending" && stale ? (
              <p className="text-xs text-warning-foreground">
                <Trans>方案已过期，采用前请重新生成。</Trans>
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      {showFooter ? (
        <ResultActions>
          {canDecide ? (
            confirming ? (
              <>
                <span className="min-w-0 text-xs text-muted-foreground">
                  <Trans>采用后应用为当前目录。</Trans>
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => setConfirming(false)}
                  >
                    <Trans>取消</Trans>
                  </Button>
                  <Button
                    size="sm"
                    disabled={!!operation || reading || failed}
                    onClick={() => decide("adopt")}
                  >
                    <Trans>确认采用</Trans>
                  </Button>
                </div>
              </>
            ) : (
              <>
                {context.onReview && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={(event) =>
                      context.onReview?.(reference, event.currentTarget)
                    }
                  >
                    <Trans>审阅调整</Trans>
                  </Button>
                )}
                <Button
                  size="sm"
                  disabled={!!operation || reading || failed}
                  onClick={() => setConfirming(true)}
                >
                  <Trans>采用方案</Trans>
                </Button>
              </>
            )
          ) : context.onReview ? (
            <Button
              size="sm"
              className="ml-auto"
              variant={
                proposal?.status === "pending" && !operations
                  ? "default"
                  : "outline"
              }
              onClick={(event) =>
                context.onReview?.(reference, event.currentTarget)
              }
            >
              <Trans>审阅调整</Trans>
            </Button>
          ) : null}
        </ResultActions>
      ) : null}
    </AssistantResult>
  );

  function decide(action: "adopt" | "discard") {
    if (!operations || operations.snapshot() || reading || failed) return;
    setConfirming(false);
    operations.start({
      kind: "proposal",
      surface: "assistant",
      projectId: context.projectId,
      proposalId: reference.id,
      action,
      commandId: crypto.randomUUID(),
      draftKey: null,
    });
  }
}

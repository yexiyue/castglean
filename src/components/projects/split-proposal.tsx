import { Trans, useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import { StructureRecovery } from "@/components/chapter-structure/recovery";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import {
  commands,
  type LocalProjectSnapshot_Serialize,
  type ProposalInfo_Serialize,
  type ResultReference,
} from "@/lib/bindings";
import { chapterChanges } from "@/lib/projects/split-review";
import type { StructureOperationRegistry } from "@/lib/structure-operation";

export function SplitProposal({
  reference,
  project,
  disabled,
  onChange,
  onLocate,
  operations,
}: {
  reference: ResultReference;
  project: LocalProjectSnapshot_Serialize;
  disabled: boolean;
  onChange: (project: LocalProjectSnapshot_Serialize) => void;
  onLocate: (sourceId: string, line: number) => void;
  operations: StructureOperationRegistry;
}) {
  const { t } = useLingui();
  const changesId = useId();
  const [proposal, setProposal] = useState<ProposalInfo_Serialize | null>(null);
  const [error, setError] = useState(false);
  const operation = useSyncExternalStore(
    operations.subscribe,
    operations.snapshot,
    operations.snapshot,
  );
  const busy = operation?.phase === "sending" || operation?.phase === "reading";
  const [refresh, setRefresh] = useState(0);
  const [onlyChanges, setOnlyChanges] = useState(true);
  const [offset, setOffset] = useState(0);
  const [confirmAdopt, setConfirmAdopt] = useState(false);
  const cancelAdopt = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (
      operation?.phase !== "done" ||
      operation.request.kind !== "proposal" ||
      operation.request.proposalId !== reference.id ||
      !operation.snapshot
    )
      return;
    onChange(operation.snapshot);
    operations.clearDone();
    setConfirmAdopt(false);
    setRefresh((value) => value + 1);
  }, [operation, operations, onChange, reference.id]);
  // Revision and explicit reload must re-read mutable proposal status.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revalidate status when the project changes or the user reloads.
  useEffect(() => {
    let active = true;
    setProposal(null);
    setOffset(0);
    setError(false);
    if (reference.kind !== "chapter_split_proposal") return;
    void commands
      .splitProposal(reference.id)
      .then((next) => {
        if (active && next.projectId === project.id) setProposal(next);
        else if (active) setError(true);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [reference.id, reference.kind, project.id, project.revision, refresh]);
  if (reference.kind !== "chapter_split_proposal")
    return (
      <p className="text-xs text-muted-foreground">
        {reference.summary} <Trans>此结果暂不支持预览。</Trans>
      </p>
    );
  if (!proposal)
    return (
      <div className="border-t pt-3 text-sm">
        {error ? (
          <>
            <p role="alert">
              <Trans>无法读取方案，原记录仍保留。</Trans>
            </p>
            <Button
              variant="ghost"
              onClick={() => setRefresh((value) => value + 1)}
            >
              <Trans>重新读取</Trans>
            </Button>
          </>
        ) : (
          <Trans>正在读取方案…</Trans>
        )}
      </div>
    );
  const stale = proposal.stale || proposal.baseRevision !== project.revision;
  function decide(action: "adopt" | "discard") {
    if (disabled || operations.snapshot()) return;
    setError(false);
    operations.start({
      kind: "proposal",
      projectId: project.id,
      proposalId: reference.id,
      action,
      commandId: crypto.randomUUID(),
      draftKey: null,
    });
    setConfirmAdopt(false);
  }
  const changes = chapterChanges(
    project.chapters,
    proposal.content.chapters,
    project.volumes,
    proposal.content.volumes,
  );
  const visible = onlyChanges
    ? changes.filter((change) => change.kind !== "unchanged")
    : changes;
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  for (const change of changes) counts[change.kind]++;
  const labels = {
    added: t({ message: "新增", comment: "候选目录中新增的章节起点" }),
    removed: t({ message: "移除", comment: "候选目录移除当前章节起点" }),
    changed: t({ message: "调整", comment: "章节标题、范围或所属分卷改变" }),
    unchanged: t({
      message: "未变化",
      comment: "当前目录与候选目录中相同的章节",
    }),
  };
  const status =
    proposal.status === "adopted"
      ? t`已采用`
      : proposal.status === "discarded"
        ? t`已放弃`
        : stale
          ? t`已过期`
          : t`待审阅`;
  return (
    <section
      aria-label={t`候选分章方案`}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="shrink-0 space-y-2 border-b p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">
            <Trans>候选分章方案</Trans>
          </h2>
          <span role="status" className="text-xs text-muted-foreground">
            {status}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          <Trans>
            新增 {counts.added} · 移除 {counts.removed} · 调整 {counts.changed}
          </Trans>
        </p>
        {stale && proposal.status === "pending" ? (
          <p className="text-sm text-foreground">
            <Trans>目录已变化，此方案已过期。请让助手重新检查。</Trans>
          </p>
        ) : null}
        <FieldLabel
          htmlFor={changesId}
          className="flex items-center gap-2 text-sm"
        >
          <Checkbox
            id={changesId}
            checked={onlyChanges}
            onCheckedChange={(checked) => {
              setOnlyChanges(checked);
              setOffset(0);
            }}
          />
          <Trans>仅看变化</Trans>
        </FieldLabel>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-2 border-b bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
          <span>
            <Trans>当前目录</Trans>
          </span>
          <span>
            <Trans>建议目录</Trans>
          </span>
        </div>
        {!visible.length ? (
          <p className="p-4 text-sm text-muted-foreground">
            <Trans>没有章节结构变化，可查看完整目录或分章规则。</Trans>
          </p>
        ) : null}
        {visible.slice(offset, offset + 50).map((change) => {
          const chapter = change.chapter;
          const filename = project.sources.find(
            (source) => source.id === chapter.sourceId,
          )?.filename;
          return (
            <PlainButton
              key={change.key}
              type="button"
              className="block w-full space-y-2 border-b px-4 py-3 text-left hover:bg-muted/40"
              onClick={() => onLocate(chapter.sourceId, chapter.heading ?? 0)}
            >
              <span className="flex flex-wrap items-center gap-2 text-xs">
                <span
                  className={
                    change.kind === "removed"
                      ? "text-destructive"
                      : change.kind === "added"
                        ? "text-foreground"
                        : "text-muted-foreground"
                  }
                >
                  {labels[change.kind]}
                </span>
                <span className="break-all text-muted-foreground">
                  {filename} · <Trans>第 {(chapter.heading ?? 0) + 1} 行</Trans>
                </span>
              </span>
              <span className="grid grid-cols-2 gap-4 text-sm">
                <span className="min-w-0 wrap-break-word">
                  {change.before?.title ?? "—"}
                </span>
                <span className="min-w-0 wrap-break-word">
                  {change.after?.title ?? "—"}
                </span>
              </span>
              {change.before &&
              change.after &&
              change.before.end !== change.after.end ? (
                <span className="block text-xs text-muted-foreground">
                  <Trans>章节结束位置已调整</Trans>
                </span>
              ) : null}
              {change.before && change.after ? (
                <span className="grid grid-cols-2 gap-4 text-xs text-muted-foreground">
                  <span>
                    {
                      project.volumes.find(
                        (volume) => volume.id === change.before?.volumeId,
                      )?.title
                    }
                  </span>
                  <span>
                    {
                      proposal.content.volumes.find(
                        (volume) => volume.id === change.after?.volumeId,
                      )?.title
                    }
                  </span>
                </span>
              ) : null}
              <span className="block text-xs text-muted-foreground">
                <Trans>查看原文上下文</Trans>
              </span>
            </PlainButton>
          );
        })}
        {visible.length > 50 ? (
          <div className="flex items-center gap-2 p-4">
            <Button
              variant="outline"
              size="sm"
              disabled={offset === 0}
              onClick={() => setOffset((value) => Math.max(0, value - 50))}
            >
              <Trans>上一页</Trans>
            </Button>
            <span className="text-xs">
              {Math.floor(offset / 50) + 1} / {Math.ceil(visible.length / 50)}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={offset + 50 >= visible.length}
              onClick={() => setOffset((value) => value + 50)}
            >
              <Trans>下一页</Trans>
            </Button>
          </div>
        ) : null}
        <AuxiliaryDialog
          title={
            <>
              {" "}
              <Trans>分章规则</Trans>{" "}
            </>
          }
        >
          <pre className="mt-2 overflow-auto text-xs whitespace-pre-wrap">
            {proposal.content.rules
              .map((rule) => `${rule.name}: ${rule.pattern}`)
              .join("\n")}
          </pre>
        </AuxiliaryDialog>
      </div>
      <div className="shrink-0 space-y-2 border-t p-4">
        <StructureRecovery
          operations={operations}
          onRead={(snapshot) => {
            onChange(snapshot);
            setRefresh((value) => value + 1);
          }}
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            <Trans>方案状态未能保存，请重新读取并检查工程修订。</Trans>
          </p>
        ) : null}
        {proposal.status === "pending" && (
          <p className="text-xs text-foreground">
            <Trans>
              采用目录后，边界变化可能使相关分析失效；历史与人工记录保留，不会自动迁移。
            </Trans>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={
              disabled ||
              busy ||
              !!operation ||
              stale ||
              proposal.status !== "pending"
            }
            onClick={() => {
              setError(false);
              setConfirmAdopt(true);
            }}
          >
            <Trans>采用整套方案</Trans>
          </Button>
          <Button
            variant="outline"
            disabled={
              disabled || busy || !!operation || proposal.status !== "pending"
            }
            onClick={() => void decide("discard")}
          >
            <Trans>放弃方案</Trans>
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setRefresh((value) => value + 1)}
          >
            <Trans>重新读取</Trans>
          </Button>
        </div>
      </div>
      <Dialog
        open={confirmAdopt}
        onOpenChange={(open) => {
          if (!busy) setConfirmAdopt(open);
        }}
      >
        <DialogContent
          scrollable="standard"
          padding="none"
          initialFocus={cancelAdopt}
          showCloseButton={!busy}
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>确认采用分章方案</Trans>
            </DialogTitle>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 py-4">
            <div className="space-y-1 rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-xs leading-5">
              <p className="font-medium wrap-break-word text-foreground">
                <Trans>工程：{project.title}</Trans>
              </p>
              <p className="text-muted-foreground tabular-nums">
                <Trans>
                  新增 {counts.added} · 移除 {counts.removed} · 调整{" "}
                  {counts.changed}
                </Trans>
              </p>
            </div>
            <ul className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-border px-3.5 py-2.5 text-xs leading-5">
              {changes
                .filter((change) => change.kind !== "unchanged")
                .slice(0, 5)
                .map((change) => {
                  const filename =
                    project.sources.find(
                      (source) => source.id === change.chapter.sourceId,
                    )?.filename ?? "";
                  return (
                    <li
                      key={change.key}
                      className="wrap-break-word tabular-nums"
                    >
                      {change.chapter.title} · {filename} ·{" "}
                      <Trans>第 {(change.chapter.heading ?? 0) + 1} 行</Trans>
                    </li>
                  );
                })}
            </ul>
            {counts.added + counts.removed + counts.changed > 5 && (
              <p className="text-xs text-muted-foreground">
                <Trans>其余变更可在方案列表中查看。</Trans>
              </p>
            )}
            <div className="space-y-1 text-xs leading-5 text-muted-foreground">
              <p>
                <Trans>
                  边界变化可能使相关分析失效；历史与人工记录保留，不会自动迁移。
                </Trans>
              </p>
              <p>
                <Trans>
                  历史音频会保留；边界变化后需要重新检查音频是否适用。
                </Trans>
              </p>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                <Trans>方案状态未能保存，请重新读取并检查工程修订。</Trans>
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              ref={cancelAdopt}
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmAdopt(false)}
            >
              <Trans>取消</Trans>
            </Button>
            <Button
              disabled={
                disabled ||
                busy ||
                !!operation ||
                stale ||
                proposal.status !== "pending"
              }
              onClick={() => void decide("adopt")}
            >
              <Trans>确认采用</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

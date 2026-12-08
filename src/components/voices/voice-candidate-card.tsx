import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId, useRef, useState } from "react";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { CandidateView } from "@/lib/bindings";
import { focusNeighborAfterRemoval } from "@/lib/focus-neighbor";

export type CandidateAction = "save" | "remove";

export function VoiceCandidateCard({
  candidate,
  busy = false,
  mutationDisabled = false,
  action = null,
  failure = null,
  onPlay,
  onSave,
  onRemove,
  children,
  footerActions,
  auditionResults,
}: {
  candidate: CandidateView;
  busy?: boolean;
  mutationDisabled?: boolean;
  action?: CandidateAction | null;
  failure?: CandidateAction | null;
  onPlay?: () => void;
  onSave?: () => void;
  onRemove?: (onRemoved: () => void) => Promise<boolean>;
  children?: ReactNode;
  footerActions?: ReactNode;
  auditionResults?: ReactNode;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const saved = !!candidate.saved_id;
  const disabled = busy || action !== null;
  async function remove() {
    if (!onRemove || removing) return;
    const restoreFocus = focusNeighborAfterRemoval(trigger.current);
    setRemoving(true);
    setRemoveFailed(false);
    try {
      // 核对失败时该回调随原操作保留，待重试确认移除后再执行。
      const removed = await onRemove(() => {
        toast.add({
          type: "success",
          title: t`已移除候选「${candidate.voice.name}」`,
        });
        restoreFocus();
      });
      if (removed) setConfirmRemove(false);
      else setRemoveFailed(true);
    } finally {
      setRemoving(false);
    }
  }
  return (
    <article aria-labelledby={titleId} className="min-w-0 rounded-xl border">
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={titleId} className="font-medium wrap-break-word">
            {candidate.voice.name}
          </h3>
          <p role="status" className="text-xs text-muted-foreground">
            {saved ? (
              <Trans comment="候选已经正式保存到音色库">已保存到音色库</Trans>
            ) : (
              <Trans comment="候选还未正式保存">尚未保存</Trans>
            )}
          </p>
        </div>
        <p className="text-sm leading-6 wrap-break-word whitespace-pre-wrap text-muted-foreground">
          {candidate.voice.transcript}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !onPlay}
            onClick={onPlay}
          >
            <Trans comment="播放候选的原始音频，不运行模型">播放原始录音</Trans>
          </Button>
          {children && (
            <AuxiliaryDialog
              keepMounted
              disabled={disabled}
              title={
                <Trans comment="打开候选的模型试听设置">打开试听配置</Trans>
              }
            >
              {children}
            </AuxiliaryDialog>
          )}
        </div>
        {auditionResults}
      </div>
      <div className="space-y-3 border-t px-4 py-3">
        {failure && (
          <p role="alert" className="text-sm leading-6 text-destructive">
            {failure === "save" ? (
              <Trans>
                保存未完成，候选仍保留。请检查存储位置是否可写、空间是否充足后重试。
              </Trans>
            ) : (
              <Trans>
                移除未完成，候选仍保留。请等待相关试听任务结束后重试。
              </Trans>
            )}
          </p>
        )}
        {action && (
          <p role="status" className="text-sm text-muted-foreground">
            {action === "save" ? (
              <Trans comment="候选正在写入音色库">正在保存音色…</Trans>
            ) : (
              <Trans comment="候选正在释放与移除">正在移除候选…</Trans>
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {saved ? (
            <Link
              to="/voices"
              search={{ library: "mine" }}
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              <Trans comment="打开保存后的个人音色库">查看我的音色</Trans>
            </Link>
          ) : (
            <Button
              size="sm"
              disabled={disabled || mutationDisabled || !onSave}
              onClick={onSave}
            >
              {failure === "save" ? (
                <Trans comment="重新保存失败的音色候选">重试保存</Trans>
              ) : (
                <Trans comment="将候选正式加入个人音色库">保存到音色库</Trans>
              )}
            </Button>
          )}
          <AlertDialog
            open={confirmRemove}
            onOpenChange={(open) => {
              if (removing) return;
              if (open) setRemoveFailed(false);
              setConfirmRemove(open);
            }}
          >
            <AlertDialogTrigger
              render={
                <Button
                  ref={trigger}
                  size="sm"
                  variant="ghost"
                  focusableWhenDisabled
                  disabled={disabled || mutationDisabled}
                />
              }
            >
              <Trans comment="移除临时候选，不删除已经入库的音色">
                移除候选
              </Trans>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="wrap-anywhere">
                  <Trans comment="Confirm discarding a temporary voice candidate; the placeholder is its display name">
                    移除候选「{candidate.voice.name}」？
                  </Trans>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {saved ? (
                    <Trans>
                      只移除当前候选，已保存的音色仍保留在音色库中。
                    </Trans>
                  ) : (
                    <Trans>这个候选尚未保存，移除后无法恢复。</Trans>
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {removeFailed && (
                <p role="alert" className="text-sm text-destructive">
                  <Trans>
                    未能确认候选已移除。关闭此窗口后可查看候选状态。
                  </Trans>
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={removing}>
                  <Trans comment="保留当前候选并关闭确认">保留候选</Trans>
                </AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={
                    removing || disabled || mutationDisabled || !onRemove
                  }
                  onClick={() => void remove()}
                >
                  <Trans comment="确认释放和移除临时候选">确认移除</Trans>
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {footerActions}
      </div>
    </article>
  );
}

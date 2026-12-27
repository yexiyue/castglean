import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId, useRef, useState } from "react";
import { ChevronRightIcon } from "@/components/icons";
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
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { toast } from "@/components/ui/toast";
import type { CandidateView } from "@/lib/bindings";
import { focusNeighborAfterRemoval } from "@/lib/focus-neighbor";
import { cn } from "@/lib/utils";
import { InlineVoicePreview } from "./inline-voice-preview";

export type CandidateAction = "save" | "remove";

export function VoiceCandidateCard({
  candidate,
  studioLayout = false,
  busy = false,
  mutationDisabled = false,
  action = null,
  failure = null,
  onSave,
  unverified = false,
  onOriginal,
  onRemove,
  children,
  footerActions,
  saveAlternative,
  referenceUse,
  auditionResults,
  auditionOpen: controlledAuditionOpen,
  onAuditionOpenChange,
}: {
  candidate: CandidateView;
  studioLayout?: boolean;
  busy?: boolean;
  mutationDisabled?: boolean;
  action?: CandidateAction | null;
  failure?: CandidateAction | null;
  onSave?: () => void;
  unverified?: boolean;
  onOriginal?: () => void;
  onRemove?: (onRemoved: () => void) => Promise<boolean>;
  children?: ReactNode;
  footerActions?: ReactNode;
  saveAlternative?: ReactNode;
  referenceUse?: "added" | "review";
  auditionResults?: ReactNode;
  auditionOpen?: boolean;
  onAuditionOpenChange?: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const auditionPanelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [uncontrolledAuditionOpen, setUncontrolledAuditionOpen] =
    useState(false);
  const auditionOpen = controlledAuditionOpen ?? uncontrolledAuditionOpen;
  function setAuditionOpen(next: boolean) {
    if (onAuditionOpenChange) onAuditionOpenChange(next);
    else setUncontrolledAuditionOpen(next);
  }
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
    <Card
      size="sm"
      role="article"
      aria-labelledby={titleId}
      className="min-w-0"
    >
      <CardHeader className="min-w-0">
        <CardTitle className="min-w-0 wrap-anywhere">
          <h3 id={titleId} className="font-medium">
            {candidate.voice.name}
          </h3>
        </CardTitle>
        {studioLayout && candidate.voice.description?.trim() && (
          <CardDescription
            className="col-start-1 line-clamp-2 text-xs wrap-anywhere"
            title={candidate.voice.description}
          >
            {candidate.voice.description}
          </CardDescription>
        )}
        <CardAction>
          <StatusIndicator
            tone={saved || referenceUse === "added" ? "success" : "idle"}
            role="status"
          >
            {saved ? (
              <Trans comment="候选已经正式保存到音色库">已保存到音色库</Trans>
            ) : referenceUse === "review" ? (
              <Trans>版本试听候选</Trans>
            ) : referenceUse === "added" ? (
              <Trans>已添加为参考</Trans>
            ) : (
              <Trans comment="候选还未正式保存">尚未保存</Trans>
            )}
          </StatusIndicator>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs leading-relaxed wrap-break-word whitespace-pre-wrap text-muted-foreground">
          {candidate.voice.transcript}
        </p>
        <InlineVoicePreview
          audioId={candidate.audio}
          onStarted={onOriginal}
          duration={candidate.voice.duration}
          name={candidate.voice.name}
          label={t({
            comment: "播放候选的原始音频，不运行模型",
            message: "播放原始录音",
          })}
          disabled={disabled}
        />
        {unverified && !referenceUse && (
          <p className="text-xs text-muted-foreground">
            {saved ? (
              <Trans>参考录音已保存，尚未验证合成效果。</Trans>
            ) : (
              <Trans>尚未验证合成效果，可先保存参考录音。</Trans>
            )}
          </p>
        )}
        {(children || auditionResults) && (
          <div
            data-slot="candidate-auditions-section"
            className="flex min-w-0 flex-col gap-2.5 rounded-md bg-muted/35 px-3 py-2.5"
          >
            {children && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="-ml-1.5 text-muted-foreground hover:text-foreground"
                  disabled={disabled}
                  aria-expanded={auditionOpen}
                  aria-controls={auditionPanelId}
                  onClick={() => setAuditionOpen(!auditionOpen)}
                >
                  <ChevronRightIcon
                    aria-hidden="true"
                    data-icon="inline-start"
                    className={cn(
                      "size-3.5 transition-transform",
                      auditionOpen && "rotate-90",
                    )}
                  />
                  {auditionOpen ? (
                    <Trans comment="收起候选的模型试听设置">收起试听配置</Trans>
                  ) : (
                    <Trans comment="打开候选的模型试听设置">打开试听配置</Trans>
                  )}
                </Button>
              </div>
            )}
            {children && auditionOpen && (
              <section
                id={auditionPanelId}
                aria-label={t({
                  message: "试听配置",
                  comment: "候选卡片内展开的模型试听配置区域",
                })}
                data-slot="candidate-audition-panel"
                className="border-t border-border/60 pt-2.5"
              >
                {children}
              </section>
            )}
            {auditionResults}
          </div>
        )}
      </CardContent>
      <CardFooter className="flex-col items-stretch gap-3">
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
          {saved || referenceUse === "review" ? (
            <Link
              to="/voices"
              search={{ library: "library" }}
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              <Trans comment="打开保存后的本地音色库">查看音色库</Trans>
            </Link>
          ) : (
            <Button
              size="sm"
              variant="default"
              disabled={disabled || mutationDisabled || !onSave}
              onClick={onSave}
            >
              {failure === "save" ? (
                <Trans comment="重新保存失败的音色候选">重试保存</Trans>
              ) : referenceUse === "added" ? (
                <Trans>另存为新音色</Trans>
              ) : (
                <Trans comment="将候选正式加入个人音色库">保存到音色库</Trans>
              )}
            </Button>
          )}
          {saveAlternative}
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
                  {saved || referenceUse ? (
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
      </CardFooter>
    </Card>
  );
}

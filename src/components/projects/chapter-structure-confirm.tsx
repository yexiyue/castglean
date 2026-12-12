import { Trans, useLingui } from "@lingui/react/macro";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type ChapterBoundaryRequest = {
  projectId: string;
  projectTitle: string;
  chapterTitle: string;
  filename: string;
  line: number;
  include: boolean;
  revision: number;
  sourceId: string;
  commandId: string;
};

export function ChapterStructureConfirm({
  request,
  visible,
  pending,
  onCancel,
  onConfirm,
}: {
  request: ChapterBoundaryRequest | null;
  visible: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (request: ChapterBoundaryRequest) => void;
}) {
  const { t } = useLingui();
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={visible && !!request}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        padding="none"
        className="sm:max-w-md"
        initialFocus={cancel}
      >
        <DialogHeader>
          <DialogTitle>
            {request?.include ? t`从此行分章` : t`合并此章`}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 py-4">
          {request && (
            <div className="space-y-1 rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-xs leading-5 text-foreground">
              <p className="wrap-break-word">
                <Trans>工程：{request.projectTitle}</Trans>
              </p>
              <p className="wrap-break-word">
                <Trans>章节：{request.chapterTitle}</Trans>
              </p>
              <p className="wrap-break-word text-muted-foreground tabular-nums">
                <Trans>
                  来源：{request.filename} · 第 {request.line + 1} 行
                </Trans>
              </p>
            </div>
          )}
          <div className="space-y-1 text-xs leading-5 text-muted-foreground">
            <p>
              <Trans>
                调整章节边界后，相关分析可能失效；历史与人工记录保留，不会自动迁移。
              </Trans>
            </p>
            <p>
              <Trans>
                历史音频会保留；边界变化后需要重新检查音频是否适用。
              </Trans>
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button ref={cancel} variant="outline" onClick={onCancel}>
            <Trans>取消</Trans>
          </Button>
          <Button
            disabled={pending}
            onClick={() => {
              if (request) onConfirm(request);
            }}
          >
            <Trans>确认调整</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

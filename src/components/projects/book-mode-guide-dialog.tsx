import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { SettingsIcon, UsersRoundIcon, UserVoiceIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { ChapterAudioMode } from "@/lib/bindings";
import { cn } from "@/lib/utils";

export function BookModeGuideDialog({
  open,
  currentMode,
  llmConfigured,
  busy,
  onConfirm,
  onSkip,
  onOpenLlmSettings,
}: {
  open: boolean;
  currentMode: ChapterAudioMode;
  llmConfigured: boolean;
  busy: boolean;
  onConfirm: (mode: ChapterAudioMode) => void;
  onSkip: () => void;
  onOpenLlmSettings: () => void;
}) {
  const { t } = useLingui();
  const [selected, setSelected] = useState<ChapterAudioMode>(currentMode);

  useEffect(() => {
    if (open) {
      setSelected(currentMode);
    }
  }, [open, currentMode]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onSkip();
      }}
    >
      <DialogContent
        data-slot="book-mode-guide-dialog"
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            <Trans>选择本书制作方式</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              每本书可独立配置，之后随时可在底部播放条的模式按钮中修改。
            </Trans>
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="py-4">
          <RadioGroup
            aria-label={t`选择本书制作方式`}
            value={selected}
            onValueChange={(value) => {
              if (value === "narrator" || value === "multi_role") {
                setSelected(value);
              }
            }}
            className="gap-0 divide-y divide-border rounded-lg border border-border"
          >
            <FieldLabel
              data-mode-option="narrator"
              className={cn(
                "flex w-full cursor-pointer items-start gap-3.5 rounded-t-lg px-4 py-3.5 text-left transition-colors",
                selected === "narrator" ? "bg-muted/60" : "hover:bg-muted/30",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border",
                  selected === "narrator"
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground",
                )}
              >
                <UserVoiceIcon className="size-4" />
              </span>
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">
                    <Trans>单音色旁白</Trans>
                  </span>
                  <Badge variant="secondary">
                    <Trans>快速听书</Trans>
                  </Badge>
                </span>
                <span className="block text-xs leading-5 text-muted-foreground">
                  <Trans>
                    选定旁白音色即可直接开听，无需配置 LLM。
                  </Trans>
                </span>
              </span>
              <RadioGroupItem value="narrator" className="mt-1" />
            </FieldLabel>

            <div
              className={cn(
                "rounded-b-lg transition-colors",
                selected === "multi_role" ? "bg-muted/60" : "hover:bg-muted/30",
              )}
            >
              <FieldLabel
                data-mode-option="multi_role"
                className="flex w-full cursor-pointer items-start gap-3.5 px-4 py-3.5 text-left"
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border",
                    selected === "multi_role"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground",
                  )}
                >
                  <UsersRoundIcon className="size-4" />
                </span>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      <Trans>多角色演播</Trans>
                    </span>
                    <Badge variant="outline">
                      <Trans>推荐体验</Trans>
                    </Badge>
                  </span>
                  <span className="block text-xs leading-5 text-muted-foreground">
                    <Trans>
                      AI 自动识别章节角色与对白，为不同角色分配独立音色。
                    </Trans>
                  </span>
                </span>
                <RadioGroupItem value="multi_role" className="mt-1" />
              </FieldLabel>
              {!llmConfigured && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-2.5 pl-15 text-xs text-muted-foreground">
                  <span>
                    <Trans>使用多角色分析前需先配置在线 LLM 连接。</Trans>
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={onOpenLlmSettings}
                  >
                    <SettingsIcon data-icon="inline-start" />
                    <Trans>去配置 LLM</Trans>
                  </Button>
                </div>
              )}
            </div>
          </RadioGroup>
        </DialogBody>

        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={onSkip}
          >
            <Trans>先跳过</Trans>
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() => onConfirm(selected)}
          >
            <Trans>确认并继续</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { ImportVoiceEntry } from "@/lib/bindings";
import { voiceConflictMessages } from "@/lib/voice-messages";
import { VoiceTerms } from "./official-voice-details";

export function ImportVoiceRow({
  entry,
  filenames,
  checked,
  disabled,
  showTerms,
  onCheckedChange,
  children,
}: {
  entry: ImportVoiceEntry;
  filenames?: string[];
  checked: boolean;
  disabled: boolean;
  showTerms: boolean;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const sources = entry.sources
    .map((index) => filenames?.[index])
    .filter(Boolean);
  const needsOptions =
    !entry.official_terms ||
    entry.existing_id ||
    entry.conflicts.length > 0 ||
    !entry.voice.description?.trim();
  return (
    <li className="min-w-0 space-y-1.5 py-3">
      <div className="flex items-start justify-between gap-2">
        <Label
          htmlFor={`voice-entry-${entry.index}`}
          className="min-w-0 flex-1 cursor-pointer items-start gap-2.5 leading-snug"
        >
          <Checkbox
            id={`voice-entry-${entry.index}`}
            className="mt-0.5"
            checked={checked}
            disabled={disabled}
            onCheckedChange={onCheckedChange}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium wrap-anywhere">
              {entry.voice.name}
            </span>
            <span className="text-xs font-normal wrap-anywhere text-muted-foreground">
              {(entry.voice.duration ?? 0).toFixed(1)} s ·{" "}
              {((entry.voice.bytes ?? 0) / 1024).toFixed(1)} KiB ·{" "}
              {entry.voice.source ??
                t({
                  comment: "音色来自用户参考录音",
                  message: "参考录音",
                })}
            </span>
          </span>
        </Label>
        <AuxiliaryDialog
          title={
            <>
              {" "}
              <Trans comment="展开导入资产与已有资产的参考文本">
                查看参考信息
              </Trans>{" "}
            </>
          }
        >
          <p className="text-sm leading-6 whitespace-pre-wrap">
            <Trans comment="音色包中录音的参考文本">
              包内参考文本：{entry.voice.transcript}
            </Trans>
          </p>
          {entry.existing_voice && (
            <p className="border-t border-border pt-3 text-sm leading-6 whitespace-pre-wrap">
              <Trans comment="已在本地保存音色的参考文本">
                本地参考文本：
                {entry.existing_voice.transcript}
              </Trans>
            </p>
          )}
        </AuxiliaryDialog>
      </div>
      {showTerms && entry.official_terms && (
        <VoiceTerms license={entry.official_terms} />
      )}
      {sources.length > 0 && (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          <Trans>来源文件：{sources.join("、")}</Trans>
        </p>
      )}
      {entry.conflicts.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {[...new Set(entry.conflicts)].map((conflict) => (
            <Badge variant="outline" key={conflict}>
              {t(voiceConflictMessages[conflict])}
            </Badge>
          ))}
        </div>
      )}
      {entry.existing_id && (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          <Trans comment="冲突预览中已存在的本地音色名称">
            本地音色：
            {entry.existing_voice?.name ?? entry.existing_id}
          </Trans>
        </p>
      )}

      {needsOptions && (
        <div className="grid gap-2.5 pt-1 sm:grid-cols-2">{children}</div>
      )}
    </li>
  );
}

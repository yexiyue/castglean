import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
  ChapterAudioUnitStyle,
  NarrationCue,
  StyleRedoOutcome,
} from "@/lib/bindings";

export type NarrationStyleChoice = "auto" | NarrationCue;

export const NARRATION_STYLE_CHOICES: readonly NarrationStyleChoice[] = [
  "auto",
  "plain",
  "joy",
  "warmth",
  "anger",
  "sadness",
  "tension",
  "surprise",
];

export const narrationStyleLabels: Record<
  NarrationStyleChoice,
  MessageDescriptor
> = {
  auto: msg`自动`,
  plain: msg`平实`,
  joy: msg`开心`,
  warmth: msg`温柔`,
  anger: msg`生气`,
  sadness: msg`难过`,
  tension: msg`紧张`,
  surprise: msg`惊讶`,
};

export function formatUnitNarrationStyle(
  style: ChapterAudioUnitStyle | null | undefined,
  i18n: I18n,
): string | null {
  if (!style) return null;
  const label = i18n._(narrationStyleLabels[style.cue]);
  return style.source === "explicit"
    ? i18n._(msg`${label}（已指定）`)
    : i18n._(msg`${label}（自动）`);
}

export function formatNarrationStyleNotice(
  notice:
    | {
        redo: StyleRedoOutcome;
        unsupportedVoices: string[];
      }
    | null
    | undefined,
  i18n: I18n,
): string | null {
  if (!notice) return null;
  if (notice.unsupportedVoices.length > 0) {
    return i18n._(
      msg`当前音色不支持朗读语气指令，已保存，切换支持音色后生效。`,
    );
  }
  if (notice.redo === "busy") {
    return i18n._(msg`已保存，当前生成任务完成后生效。`);
  }
  if (notice.redo === "started") {
    return i18n._(msg`已保存，正在自动重录受影响片段。`);
  }
  return null;
}

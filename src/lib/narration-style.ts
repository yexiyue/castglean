import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
  ChapterAudioUnitStyle,
  ModelEntry,
  NarrationCue,
  StyleAnalysisMode,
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

/** Resolve the displayed choice without overwriting the saved fallback policy. */
export function styleAnalysisChoice(mode: StyleAnalysisMode, ready: boolean) {
  return mode === "prefer_local" ? (ready ? "local_only" : "llm") : mode;
}

export function styleAnalysisLabel(mode: StyleAnalysisMode, ready: boolean) {
  if (styleAnalysisChoice(mode, ready) === "llm") return msg`LLM 分析`;
  return ready ? msg`本地分析` : msg`暂不分析`;
}

/** Undefined means the model catalog or the active binding is not yet known. */
export function narrationStyleSupport(
  entries: readonly ModelEntry[],
  active: Pick<ModelEntry, "backend" | "model"> | null | undefined,
): boolean | undefined {
  if (!active) return undefined;
  return entries.find(
    (entry) => entry.backend === active.backend && entry.model === active.model,
  )?.capabilities.narration_style;
}

export function formatNarrationCue(cue: NarrationCue, i18n: I18n): string {
  return i18n._(narrationStyleLabels[cue]);
}

export function formatAutoNarrationStyleOption(
  analyzedCue: NarrationCue | null | undefined,
  i18n: I18n,
): string {
  if (!analyzedCue) return i18n._(narrationStyleLabels.auto);
  const label = formatNarrationCue(analyzedCue, i18n);
  return i18n._(msg`自动（${label}）`);
}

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
  supported: boolean | undefined,
  hasDirection: boolean,
): string | null {
  if (supported !== true && notice?.unsupportedVoices.length && hasDirection) {
    return i18n._(
      msg`当前音色不支持朗读语气指令，已保存，切换支持音色后生效。`,
    );
  }
  if (notice?.redo === "busy") {
    return i18n._(msg`已保存，当前生成任务完成后生效。`);
  }
  if (notice?.redo === "started") {
    return i18n._(msg`已保存，正在自动重录受影响片段。`);
  }
  if (supported === false && hasDirection) {
    return i18n._(msg`当前音色不支持朗读语气指令，切换支持音色后生效。`);
  }
  return null;
}

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { EmotionError } from "@/lib/bindings";

type AnalysisFailure = Exclude<EmotionError, "cancelled">;
export type EmotionFailure = AnalysisFailure | "read";

export const emotionErrors = {
  model_unavailable: msg`请先准备或验证 Liudev RoBERTa。`,
  changed: msg`原文或标注已变化，请重新选择片段。`,
  too_large: msg`本章片段过多，请选择单个片段分析。`,
  selection_limit: msg`已达到本章保存选区的上限。`,
  empty: msg`没有可分析的正文。`,
  failed: msg`情绪分析未完成，请重试。`,
} satisfies Record<AnalysisFailure, MessageDescriptor>;

export function analysisFailure(error: unknown): AnalysisFailure {
  return typeof error === "string" && Object.hasOwn(emotionErrors, error)
    ? (error as AnalysisFailure)
    : "failed";
}

export const emotionLabels: Record<string, MessageDescriptor> = {
  anger: msg`愤怒`,
  annoyance: msg`恼火`,
  disapproval: msg`不赞同`,
  disgust: msg`厌恶`,
  fear: msg`恐惧`,
  nervousness: msg`紧张`,
  embarrassment: msg`尴尬`,
  disappointment: msg`失望`,
  gratitude: msg`感激`,
  joy: msg`喜悦`,
  amusement: msg`觉得有趣`,
  excitement: msg`兴奋`,
  optimism: msg`乐观`,
  pride: msg`自豪`,
  relief: msg`如释重负`,
  admiration: msg`钦佩`,
  approval: msg`赞同`,
  love: msg`喜爱`,
  caring: msg`关心`,
  desire: msg`渴望`,
  neutral: msg`中性`,
  sadness: msg`悲伤`,
  grief: msg`悲痛`,
  remorse: msg`懊悔`,
  surprise: msg`惊讶`,
  realization: msg`恍然大悟`,
  curiosity: msg`好奇`,
  confusion: msg`困惑`,
  tone_positive: msg`积极`,
  tone_negative: msg`消极`,
  tone_neutral: msg`中性`,
};

import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
  BatchChapter_Serialize,
  BatchStatus,
  ChapterStage,
  ListeningBatch_Serialize,
  Progress_Serialize,
  RunStatus,
} from "@/lib/bindings";

const stages: Record<ChapterStage, MessageDescriptor> = {
  queued: msg`待生成`,
  checking: msg`正在检查`,
  analyzing: msg`正在分析角色`,
  casting: msg`正在分配音色`,
  waiting_for_audio: msg`等待生成音频`,
  generating: msg`正在生成音频`,
  reused: msg`沿用已有音频`,
  completed: msg`已生成`,
  failed: msg`失败`,
};

export function listeningFailure(error: string, i18n: I18n) {
  switch (error) {
    case "analysis_model_required":
      return i18n._(msg`请选择分析模型`);
    case "narrator_changed":
      return i18n._(msg`旁白已更改，批次结束后可用新配音重试`);
    case "voice_required":
      return i18n._(msg`缺少可用音色`);
    case "analysis_failed":
      return i18n._(msg`角色分析失败`);
    case "casting_blocked":
      return i18n._(msg`无法自动分配音色`);
    case "source_changed":
      return i18n._(msg`章节已变化，请重新开始`);
    default:
      return i18n._(msg`音频生成失败`);
  }
}

export function listeningStage(
  chapter: BatchChapter_Serialize,
  status: BatchStatus,
  i18n: I18n,
) {
  if (chapter.error) return listeningFailure(chapter.error, i18n);
  if (
    status !== "running" &&
    !["failed", "completed", "reused"].includes(chapter.stage)
  )
    return i18n._(msg`待继续`);
  return i18n._(stages[chapter.stage]);
}

export function analysisTaskLabel(
  status: RunStatus,
  progress: Progress_Serialize | null,
  readFailed: boolean,
  i18n: I18n,
): string {
  if (status === "cancelled") return i18n._(msg`分析已取消`);
  if (status === "interrupted") return i18n._(msg`分析已中断`);
  if (status === "failed") return i18n._(msg`分析失败`);
  if (status === "succeeded") return i18n._(msg`分析已完成`);
  if (status === "cancelling") return i18n._(msg`正在停止`);
  if (status !== "running") return i18n._(msg`等待开始`);
  if (readFailed) return i18n._(msg`暂时无法读取分析进度`);
  if (progress && progress.total > 0 && progress.completed === progress.total)
    return i18n._(msg`正在保存分析结果…`);
  if (progress?.agent) {
    return progress.agent.stage === "review"
      ? i18n._(msg`正在预审`)
      : i18n._(msg`正在标注`);
  }
  return i18n._(msg`正在准备分析…`);
}

export function batchStatusText(
  batch: Pick<ListeningBatch_Serialize, "status" | "failed">,
  i18n: I18n,
): string | null {
  if (batch.status === "stopped") return i18n._(msg`已停止`);
  if (batch.status === "interrupted") return i18n._(msg`已中断`);
  if (batch.failed > 0) return i18n._(msg`${batch.failed} 章失败`);
  return null;
}

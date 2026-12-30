import { llmErrors } from "./llm";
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

export function listeningRecovery(error?: string | null) {
  switch (error) {
    case "analysis_authentication":
    case "analysis_credential_unavailable":
    case "analysis_permission_denied":
    case "analysis_request_rejected":
    case "analysis_configuration_unavailable":
      return "connection";
    case "analysis_configuration_changed":
    case "analysis_model_required":
    case "analysis_capability_unavailable":
    case "analysis_model_not_found":
    case "analysis_context_overflow":
      return "model";
    case "model_incompatible":
    case "model_required":
    case "voice_required":
    case "voice_resource_required":
      return "resources";
    case "voice_missing":
    case "voice_route_changed":
    case "no_matching_voice":
    case "narrator_required":
      return "casting";
    case "engine_load_failed":
    case "unit_synthesis_failed":
      return "device";
    default:
      return null;
  }
}

export function listeningFailure(error: string, i18n: I18n) {
  switch (error) {
    case "analysis_configuration_unavailable":
      return i18n._(msg`分析连接不可用，请检查服务连接。`);
    case "analysis_configuration_changed":
      return i18n._(msg`分析配置已更新，请重新确认模型。`);
    case "analysis_budget_exhausted":
      return i18n._(msg`本次分析已达到用量上限。`);
    case "analysis_context_overflow":
      return i18n._(msg`上下文过长，请选择容量更大的模型。`);
    case "analysis_storage_failed":
      return i18n._(msg`无法保存分析结果，请检查存储空间和权限。`);
    case "analysis_stale_project":
      return i18n._(msg`工程已变化，请刷新后重试。`);
    case "analysis_interrupted":
      return i18n._(msg`分析已中断，可继续处理未完成的部分。`);
    case "model_incompatible":
      return i18n._(msg`当前语言和设备暂无已验证的模型推荐`);
    case "model_required":
      return i18n._(msg`请先准备本机语音模型。`);
    case "voice_resource_required":
      return i18n._(msg`已选音色需要的模型尚未就绪。`);
    case "voice_missing":
      return i18n._(msg`已选音色已丢失，请重新选择。`);
    case "voice_route_changed":
      return i18n._(msg`音色对应的模型或参考音频已变化，请重新确认。`);
    case "no_matching_voice":
      return i18n._(msg`没有符合角色要求的音色，请手动选角。`);
    case "narrator_required":
      return i18n._(msg`缺少可用旁白，请选择旁白音色。`);
    case "analysis_model_required":
      return i18n._(msg`请选择分析模型`);
    case "narrator_changed":
      return i18n._(msg`旁白已更改，批次结束后可用新配音重试`);
    case "voice_required":
      return i18n._(msg`缺少可用音色`);
    case "engine_load_failed":
      return i18n._(msg`语音模型加载失败，请检查设备和资源。`);
    case "unit_synthesis_failed":
      return i18n._(msg`语音合成失败，可更换设备后重试。`);
    case "analysis_failed":
      return i18n._(msg`角色分析失败`);
    case "casting_blocked":
      return i18n._(msg`无法自动分配音色`);
    case "source_changed":
      return i18n._(msg`章节已变化，请重新开始`);
    default:
      if (error.startsWith("analysis_")) {
        const key = error.slice("analysis_".length);
        if (Object.hasOwn(llmErrors, key))
          return i18n._(llmErrors[key as keyof typeof llmErrors]);
        return i18n._(msg`角色分析失败`);
      }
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

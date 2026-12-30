import { useLingui } from "@lingui/react/macro";
import type { ListenClip } from "../listen-batch";
import type { Clip } from "./session";

export function ListenError({ code }: { code?: string | null }) {
  const { t } = useLingui();
  if (!code || code === "dialogue_cancelled") return null;
  function message() {
    switch (code) {
      case "input_busy":
        return t`请先结束麦克风录音或其他采集。`;
      case "capture_unsupported":
        return t`当前系统不支持录制电脑声音。可选择麦克风或导入文件。`;
      case "capture_permission":
        return t`请在系统设置中允许织声录制系统音频，然后重试。`;
      case "capture_unavailable":
        return t`没有可用的输出设备。请检查连接，或选择麦克风。`;
      case "capture_interrupted":
        return t`设备已断开或输出发生变化，请重新选择。`;
      case "listen_retake_no_speech":
        return t`这次重录没有检测到对白，已保留原录音。请重新播放台词再试。`;
      case "capture_no_speech":
        return t`没有等到对白。请先开始监听再播放，或改用手动录制。`;
      case "capture_silent":
        return t`没有录到声音。请检查播放音量、输出设备和系统录音权限。`;
      case "listen_capacity":
        return t`暂存空间不足。请删除片段或先完成本批录音。`;
      case "listen_expired":
        return t`采集已结束，请回工作室查看录音。`;
      case "listen_busy":
        return t`正在处理，请稍后重试。`;
      case "listen_playing":
        return t`请停止播放后再录制。`;
      case "asr_unavailable":
        return t`本机转写模型未就绪，可手填逐字稿。`;
      case "asr_failed":
        return t`转写失败，请重试或手填逐字稿。`;
      case "preview_failed":
        return t`克隆试听失败，请检查模型后重试。`;
      case "silent_reference":
      case "dialogue_silent":
        return t`没有检测到有效人声，请回听原声或重录。`;
      case "dialogue_invalid_input":
        return t`录音无法用于提取人声，请重录。`;
      case "dialogue_resource_changed":
      case "dialogue_resource_unavailable":
        return t`人声模型需要重新检查，可先使用原声。`;
      case "dialogue_invalid_output":
      case "dialogue_inference_failed":
        return t`未能提取人声，请重试或使用原声。`;
      case "insufficient_space":
        return t`磁盘空间不足，请清理后重试。`;
      case "plan_changed":
        return t`下载内容已变化，请重新确认。`;
      case "prepare_failed":
        return t`准备失败，请检查网络和存储空间后重试。`;
      case "models_unavailable":
        return t`无法读取本机模型，请重试。`;
      default:
        return t`操作未完成，请检查当前片段后重试。`;
    }
  }
  return (
    <p role="alert" className="text-xs text-destructive">
      {message()}
    </p>
  );
}

export function processing(clip: Clip) {
  return ["queued", "isolating", "transcribing"].includes(clip.stage);
}

export function ClipStatus({ clip }: { clip: Clip | ListenClip }) {
  const { t } = useLingui();
  if ("confirmed" in clip)
    return clip.confirmed && clip.rights ? t`已核对` : t`待核对`;
  switch (clip.stage) {
    case "queued":
      return t`排队中`;
    case "isolating":
      return t`提取人声中`;
    case "transcribing":
      return t`转写中`;
    case "failed":
      return t`处理失败`;
    case "cancelled":
      return t`已取消`;
  }
  if (clip.interrupted) return t`录制中断，需回听`;
  return clip.selected_isolated ? t`已提取人声` : t`已录制`;
}

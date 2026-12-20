import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@/components/ui/badge";
import type {
  InferenceDevice,
  RecommendationBlocker,
  SpeechReason,
} from "@/lib/bindings";
import { synthesisDeviceLabel } from "@/lib/models";

export function ModelRecommendationBlockers({
  blockers,
}: {
  blockers: RecommendationBlocker[];
}) {
  return (
    <>
      {blockers.includes("memory") && (
        <span>
          <Trans>可用内存不足，或暂时无法确认内存满足模型要求。</Trans>
        </span>
      )}
      {blockers.includes("disk") && (
        <span>
          <Trans>模型缓存卷的可用空间不足。</Trans>
        </span>
      )}
    </>
  );
}

export type RecommendationKind = "primary" | "lighter";

/** 推荐先准备（或轻量备选）的标记，放在模型名称旁。 */
export function RecommendationBadge({ kind }: { kind: RecommendationKind }) {
  return (
    <Badge variant="secondary" data-slot="model-recommendation">
      {kind === "primary" ? (
        <Trans comment="首次准备时推荐先准备的模型">推荐先准备</Trans>
      ) : (
        <Trans comment="更轻量的备选模型">轻量备选</Trans>
      )}
    </Badge>
  );
}

/** 推荐依据，写在状态列的次要文字里。 */
export function useSpeechReasons() {
  const { t } = useLingui();
  const reasons = {
    manual: t`按手动顺序选择，偏好仅用于未排序的模型。`,
    feedback: t`已考虑你对旁白音色的反馈。`,
    quality: t`按听评分选择，分数相同时优先支持语气控制的模型。`,
    realtime: t`在能跟上播放的模型中优先考虑听评分。`,
    speed: t`按实测实时率选择，生成耗时越短越优先。`,
    compact: t`测评数据不足，优先使用兼容的轻量模型。`,
    expressive: t`测评数据不足，优先使用支持语气控制的兼容模型。`,
    compatible: t`测评数据不足，按设备和语言兼容性选择。`,
    unverified: t`暂无匹配的测评，使用本机可用的模型。`,
  };
  return reasons;
}

export function useRecommendationReason(reason?: SpeechReason | null) {
  const reasons = useSpeechReasons();
  const { t } = useLingui();
  return (kind: RecommendationKind, device: InferenceDevice) =>
    kind === "primary"
      ? reason
        ? reasons[reason]
        : t({
            comment: "推荐依据：目标推理设备",
            message: `使用 ${synthesisDeviceLabel(device)} 合成`,
          })
      : t({
          comment: "推荐依据：比首选更轻量的备选",
          message: "比首选更轻量的备选",
        });
}

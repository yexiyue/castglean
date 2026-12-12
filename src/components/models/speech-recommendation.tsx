import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@/components/ui/badge";
import type { InferenceDevice, RecommendationBlocker } from "@/lib/bindings";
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
export function useRecommendationReason() {
  const { t } = useLingui();
  return (kind: RecommendationKind, device: InferenceDevice) =>
    kind === "primary"
      ? t({
          comment: "推荐依据：已在本机的该设备上验证可合成",
          message: `已验证可在本机 ${synthesisDeviceLabel(device)} 合成`,
        })
      : t({
          comment: "推荐依据：比首选更轻量的备选",
          message: "比首选更轻量的备选",
        });
}

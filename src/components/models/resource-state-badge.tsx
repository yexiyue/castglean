import { useLingui } from "@lingui/react/macro";
import { Badge } from "@/components/ui/badge";
import type { ResourceState } from "@/lib/bindings";
import { stateLabel, variantOf } from "@/lib/models";

/**
 * 资源状态按是否需要关注分级：已就绪与未下载是常态，用普通文字；
 * 进行中、暂停、部分就绪与失败才用徽章（进行中=次要、暂停/部分=警告、失败=错误）。
 */
export function ResourceStateBadge({ resource }: { resource: ResourceState }) {
  const { t } = useLingui();
  const text = t(stateLabel(resource).label);
  const variant = variantOf(resource);
  if (variant === "Ready")
    return <span className="text-xs font-medium text-foreground">{text}</span>;
  if (variant === "Missing")
    return <span className="text-xs text-muted-foreground">{text}</span>;
  const badgeVariant =
    variant === "Downloading" || variant === "Preparing"
      ? "secondary"
      : variant === "Paused" || variant === "Partial"
        ? "warning"
        : "destructive";
  return <Badge variant={badgeVariant}>{text}</Badge>;
}

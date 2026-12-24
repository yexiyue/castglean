import { useLingui } from "@lingui/react/macro";
import {
  StatusIndicator,
  type StatusTone,
} from "@/components/ui/status-indicator";
import type { ResourceState } from "@/lib/bindings";
import { stateLabel, variantOf } from "@/lib/models";

export function ResourceStateBadge({ resource }: { resource: ResourceState }) {
  const { t } = useLingui();
  const text = t(stateLabel(resource).label);
  const variant = variantOf(resource);
  let tone: StatusTone = "error";
  if (variant === "Ready") tone = "success";
  else if (variant === "Missing") tone = "idle";
  else if (variant === "Downloading" || variant === "Preparing")
    tone = "running";
  else if (variant === "Paused" || variant === "Partial") tone = "warning";
  return <StatusIndicator tone={tone}>{text}</StatusIndicator>;
}

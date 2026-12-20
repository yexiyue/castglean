import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { ListRefreshing } from "@/components/resource-list";
import { TaskProgress } from "@/components/task-progress";
import { CircularProgress } from "@/components/ui/progress";
import { useModelInventory } from "@/hooks/use-model-resources";

/** Keep the existing list usable and its toolbar stable during refresh. */
export function ModelInventoryRefresh({ label }: { label: string }) {
  const scan = useModelInventory();
  if (!scan) return <ListRefreshing label={label} />;
  return (
    <span
      role="status"
      className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
    >
      <CircularProgress
        value={scan.checked}
        max={scan.total}
        aria-label={label}
        className="size-4"
      />
      <span aria-hidden="true">
        {scan.checked}/{scan.total}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function ModelInventoryProgress() {
  const scan = useModelInventory();
  const { t } = useLingui();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    // Fast local scans finish before the placeholder needs an explanation.
    const timer = window.setTimeout(() => setVisible(true), 450);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div data-slot="model-inventory" className="shrink-0 py-2">
      <TaskProgress
        compact
        unit="items"
        label={scan ? t`正在检查本机语音模型` : t`正在读取本机模型`}
        current={scan?.checked}
        total={scan?.total}
      />
    </div>
  );
}

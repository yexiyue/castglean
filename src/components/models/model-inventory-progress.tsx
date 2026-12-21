import { ListRefreshing } from "@/components/resource-list";
import { CircularProgress } from "@/components/ui/progress";
import { useModelInventory } from "@/hooks/use-model-resources";

/** Keep the existing list usable and its toolbar stable during refresh. */
export function ModelInventoryRefresh({ label }: { label: string }) {
  const scan = useModelInventory();
  if (!scan) return <ListRefreshing label={label} />;
  return (
    <span
      role="status"
      data-slot="model-inventory"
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

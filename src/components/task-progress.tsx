import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { CircularProgress, Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/models";
import { progressText, taskProgress } from "@/lib/task-progress";
import { cn } from "@/lib/utils";

type ProgressProps = {
  label: string;
  name?: string;
  current?: number | null;
  total?: number | null;
  paused?: boolean;
};

function useMeter({ current, total, paused, label, name }: ProgressProps) {
  const { i18n, t } = useLingui();
  const { value, max, percent } = taskProgress(current, total);
  const text = progressText(percent, i18n.locale);
  return {
    text,
    value,
    max,
    name: name ?? label,
    valueText: text ?? (paused ? label : t`进行中`),
  };
}

/** Compact status column. Avoid announcing every byte as a new status. */
export function TaskRing({
  detail,
  ...props
}: ProgressProps & { detail?: string | null }) {
  const { text, value, max, name, valueText } = useMeter(props);
  return (
    <div
      data-slot="task-ring"
      className="flex min-w-0 items-center gap-2 text-xs tabular-nums"
    >
      <CircularProgress
        value={value}
        max={max}
        aria-label={name}
        aria-valuetext={valueText}
        paused={props.paused}
        className={cn("size-5", props.paused && "text-muted-foreground")}
      />
      <div className="min-w-0">
        <div className="flex items-baseline gap-1.5">
          <span className="truncate" title={props.label}>
            {props.label}
          </span>
          {text && <span className="shrink-0 font-medium">{text}</span>}
        </div>
        {detail && (
          <div className="truncate text-muted-foreground" title={detail}>
            {detail}
          </div>
        )}
      </div>
    </div>
  );
}

/** The label is the phase being measured, not a promise that the whole task is done. */
export function TaskProgress({
  unit,
  detail,
  compact = false,
  ...props
}: ProgressProps & {
  unit?: "bytes" | "items";
  detail?: ReactNode;
  compact?: boolean;
}) {
  const { text, value, max, name, valueText } = useMeter(props);
  const { label, current, total, paused } = props;
  const format = unit === "bytes" ? formatBytes : String;
  const count =
    unit && current != null && Number.isFinite(current) && current >= 0
      ? text
        ? `${format(current)} / ${format(total)}`
        : format(current)
      : null;
  const summary = compact && count ? count : text;
  const secondaryCount = compact ? null : count;
  return (
    <div
      data-slot="task-progress"
      className="flex w-full min-w-0 flex-col gap-2 tabular-nums"
    >
      <div className="flex items-baseline justify-between gap-3 text-sm font-medium">
        <span role="status" className="min-w-0 wrap-anywhere">
          {label}
        </span>
        {summary && <span className="shrink-0">{summary}</span>}
      </div>
      <Progress
        value={value}
        max={max}
        aria-label={name}
        aria-valuetext={valueText}
        tone={paused ? "muted" : "default"}
      />
      {(secondaryCount || detail) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {secondaryCount && <span>{secondaryCount}</span>}
          {detail && <span>{detail}</span>}
        </div>
      )}
    </div>
  );
}

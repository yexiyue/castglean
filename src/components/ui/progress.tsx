import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { useLingui } from "@lingui/react/macro";
import { cn } from "cn";

function Progress({
  className,
  children,
  value,
  tone = "default",
  ...props
}: ProgressPrimitive.Root.Props & { tone?: "default" | "muted" }) {
  const { t } = useLingui();
  return (
    <ProgressPrimitive.Root
      value={value}
      getAriaValueText={value == null ? () => t`进行中` : undefined}
      data-slot="progress"
      className={cn("flex w-full min-w-0 flex-wrap gap-2", className)}
      {...props}
    >
      {children}
      <ProgressTrack>
        <ProgressIndicator
          className={cn(
            tone === "muted" && "bg-muted-foreground",
            value == null && (tone === "muted" ? "w-0" : "progress-pending"),
          )}
        />
      </ProgressTrack>
    </ProgressPrimitive.Root>
  );
}

function CircularProgress({
  value,
  min = 0,
  max = 100,
  className,
  paused = false,
  ...props
}: ProgressPrimitive.Root.Props & { paused?: boolean }) {
  const { t } = useLingui();
  const percent =
    value == null || max <= min
      ? null
      : Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  return (
    <ProgressPrimitive.Root
      data-slot="circular-progress"
      value={value}
      min={min}
      max={max}
      data-paused={paused || undefined}
      getAriaValueText={
        value == null ? () => (paused ? t`已暂停` : t`进行中`) : undefined
      }
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={cn(
          "size-full fill-none stroke-current",
          percent == null && !paused
            ? "motion-safe:animate-spin"
            : "-rotate-90",
        )}
        strokeWidth="2.5"
      >
        <circle cx="12" cy="12" r="9" opacity="0.18" />
        <circle
          cx="12"
          cy="12"
          r="9"
          pathLength="100"
          strokeLinecap={percent === 0 ? "butt" : "round"}
          strokeDasharray={`${percent ?? (paused ? 0 : 23)} 100`}
        />
      </svg>
    </ProgressPrimitive.Root>
  );
}

function ProgressTrack({ className, ...props }: ProgressPrimitive.Track.Props) {
  return (
    <ProgressPrimitive.Track
      className={cn(
        "relative flex h-1.5 w-full items-center overflow-hidden rounded-full bg-foreground/10",
        className,
      )}
      data-slot="progress-track"
      {...props}
    />
  );
}

function ProgressIndicator({
  className,
  ...props
}: ProgressPrimitive.Indicator.Props) {
  return (
    <ProgressPrimitive.Indicator
      data-slot="progress-indicator"
      className={cn(
        "h-full shrink-0 rounded-full bg-primary transition-none",
        className,
      )}
      {...props}
    />
  );
}

function ProgressLabel({ className, ...props }: ProgressPrimitive.Label.Props) {
  return (
    <ProgressPrimitive.Label
      className={cn("text-sm font-medium", className)}
      data-slot="progress-label"
      {...props}
    />
  );
}

function ProgressValue({ className, ...props }: ProgressPrimitive.Value.Props) {
  return (
    <ProgressPrimitive.Value
      className={cn(
        "ml-auto text-sm text-muted-foreground tabular-nums",
        className,
      )}
      data-slot="progress-value"
      {...props}
    />
  );
}

export {
  CircularProgress,
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
};

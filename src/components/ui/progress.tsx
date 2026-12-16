import { Progress as ProgressPrimitive } from "@animate-ui/react/primitives/base-ui/progress";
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
      className={cn("flex flex-wrap gap-3", className)}
      {...props}
    >
      {children}
      <ProgressTrack>
        <ProgressIndicator
          className={tone === "muted" ? "bg-muted-foreground" : undefined}
        />
      </ProgressTrack>
    </ProgressPrimitive.Root>
  );
}

function CircularProgress({
  value,
  max = 100,
  className,
  ...props
}: ProgressPrimitive.Root.Props) {
  const percent =
    value == null ? null : Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <ProgressPrimitive.Root
      data-slot="circular-progress"
      value={value}
      max={max}
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={cn(
          "size-full fill-none stroke-current",
          percent == null ? "motion-safe:animate-spin" : "-rotate-90",
        )}
        strokeWidth="2"
      >
        <circle cx="12" cy="12" r="9" opacity="0.3" />
        <circle
          cx="12"
          cy="12"
          r="9"
          pathLength="100"
          strokeLinecap="round"
          strokeDasharray={`${percent ?? 23} 100`}
        />
      </svg>
    </ProgressPrimitive.Root>
  );
}

function ProgressTrack({ className, ...props }: ProgressPrimitive.Track.Props) {
  return (
    <ProgressPrimitive.Track
      className={cn(
        "relative flex h-1 w-full items-center overflow-x-hidden rounded-full bg-muted",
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
        "h-full bg-primary transition-colors motion-reduce:transition-none",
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

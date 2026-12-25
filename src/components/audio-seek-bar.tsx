import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Slider } from "@/components/ui/slider";
import { formatClock } from "@/lib/chapter-playback";
import { cn } from "@/lib/utils";
import "./audio-seek-bar.css";

type Props = {
  time: number;
  inline?: boolean;
  disabled?: boolean;
  duration: number;
  onSeek: (seconds: number) => void;
};

export function AudioSeekBar({
  time,
  duration,
  onSeek,
  inline = false,
  disabled,
}: Props) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const hasDuration = duration > 0;
  if (!hasDuration && !inline) return null;
  const max = hasDuration ? duration : 1;
  const value = hasDuration ? Math.min(duration, draft ?? time) : 0;
  const preview = draft ?? hover ?? value;
  function format(seconds: number) {
    if (!inline || duration >= 10) return formatClock(seconds);
    // Whole seconds can make a 1.8 s clip look finished at the one-second mark.
    const precision = duration < 1 ? 2 : 1;
    return `0:${seconds.toFixed(precision).padStart(3 + precision, "0")}`;
  }
  const clock = (seconds: number) =>
    hasDuration ? `${format(seconds)} / ${format(duration)}` : "0:00";
  const slider = (
    <Slider
      aria-label={t`播放进度`}
      value={value}
      max={max}
      step={hasDuration && duration < 1 ? 0.01 : 0.1}
      disabled={disabled || !hasDuration}
      animated={false}
      onPointerCancel={() => setDraft(null)}
      className={
        inline
          ? cn(
              "min-w-16 flex-1 [&_[data-slot=slider-control]]:h-6 [&_[data-slot=slider-thumb]]:size-2.5 [&_[data-slot=slider-thumb]]:border-primary [&_[data-slot=slider-thumb]]:bg-primary [&_[data-slot=slider-track]]:bg-foreground/15",
              (disabled || !hasDuration) &&
                "[&_[data-slot=slider-thumb]]:opacity-0",
            )
          : undefined
      }
      getAriaValueText={(_, seconds) => clock(seconds)}
      onValueChange={(seconds) => setDraft(Number(seconds))}
      onValueCommitted={(seconds, details) => {
        setDraft(null);
        if (
          hasDuration &&
          details.event.type !== "pointercancel" &&
          details.event.type !== "touchcancel"
        ) {
          onSeek(Number(seconds));
        }
      }}
    />
  );
  if (inline) {
    return (
      <>
        {slider}
        <span
          aria-hidden
          className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {clock(value)}
        </span>
      </>
    );
  }
  return (
    <div
      className="chapter-seek"
      onPointerMove={(event) => {
        if (event.pointerType === "touch") return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        setHover(
          Math.max(0, Math.min(1, (event.clientX - left) / width)) * duration,
        );
      }}
      onKeyDownCapture={() => setHover(null)}
      onPointerLeave={() => setHover(null)}
      onPointerCancel={() => {
        setDraft(null);
        setHover(null);
      }}
    >
      {slider}
      <span
        className="chapter-seek-preview"
        aria-hidden="true"
        data-time={clock(preview)}
        style={{
          left: `clamp(4rem, ${(preview / duration) * 100}%, calc(100% - 4rem))`,
        }}
      />
    </div>
  );
}

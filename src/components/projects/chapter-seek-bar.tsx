import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Slider } from "@/components/ui/slider";
import { formatClock } from "@/lib/chapter-playback";
import "./chapter-seek-bar.css";

type Props = {
  time: number;
  duration: number;
  onSeek: (seconds: number) => void;
};

export function ChapterSeekBar({ time, duration, onSeek }: Props) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  if (!(duration > 0)) return null;
  const value = Math.min(duration, draft ?? time);
  const preview = draft ?? hover ?? value;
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
      <Slider
        aria-label={t`播放进度`}
        value={value}
        max={duration}
        step={0.1}
        getAriaValueText={(_, seconds) =>
          `${formatClock(seconds)} / ${formatClock(duration)}`
        }
        onValueChange={(seconds) => setDraft(Number(seconds))}
        onValueCommitted={(seconds, details) => {
          setDraft(null);
          if (
            details.event.type !== "pointercancel" &&
            details.event.type !== "touchcancel"
          ) {
            onSeek(Number(seconds));
          }
        }}
      />
      <span
        className="chapter-seek-preview"
        aria-hidden="true"
        data-time={`${formatClock(preview)} / ${formatClock(duration)}`}
        style={{
          left: `clamp(4rem, ${(preview / duration) * 100}%, calc(100% - 4rem))`,
        }}
      />
    </div>
  );
}

import { useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { AudioSeekBar } from "@/components/audio-seek-bar";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatClock } from "@/lib/chapter-playback";
import { cn } from "@/lib/utils";
import { AuditionIcon } from "./audition-icon";
import { discardUnusedAudio, useVoicePlayer } from "./voice-player";

function PlaybackTime({
  media,
  duration,
  disabled,
  compact,
}: {
  media: HTMLAudioElement;
  duration: number;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [time, setTime] = useState(media.currentTime);
  useEffect(() => {
    let frame = 0;
    function sync() {
      cancelAnimationFrame(frame);
      setTime(media.currentTime);
      if (!compact && !media.paused && !media.ended) {
        frame = requestAnimationFrame(sync);
      }
    }
    const events = ["play", "pause", "timeupdate", "seeked", "ended"];
    for (const event of events) media.addEventListener(event, sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      for (const event of events) media.removeEventListener(event, sync);
    };
  }, [media, compact]);
  if (compact) {
    return (
      <span className="ml-1 text-xs text-muted-foreground tabular-nums">
        {formatClock(time)}
      </span>
    );
  }
  return (
    <AudioSeekBar
      inline
      time={time}
      duration={duration}
      disabled={disabled}
      onSeek={(seconds) => {
        media.currentTime = seconds;
        setTime(seconds);
      }}
    />
  );
}

export function InlineVoicePreview({
  label,
  name,
  audioId,
  loadAudio,
  onStarted,
  disabled,
  variant = "player",
  showLabel = false,
  className,
}: {
  label: string;
  name: string;
  audioId?: string;
  loadAudio?: () => Promise<string>;
  onStarted?: (audioId: string) => void;
  disabled?: boolean;
  variant?: "player" | "compact" | "row" | "icon";
  showLabel?: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const {
    activeId,
    playingId,
    loadingId,
    reservePlayback,
    toggleInline,
    stopInline,
    inlineOwner,
    inlineError,
    audio,
  } = useVoicePlayer();
  const owner = useId();
  const mounted = useRef(false);
  const [resolved, setResolved] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = audioId ?? resolved;
  const isActive = owner === inlineOwner && !!current && current === activeId;
  const isLoading = loading || (isActive && current === loadingId);
  const needsRetry = failed || (isActive && inlineError);
  const playing = isActive && current === playingId;
  const recording = isActive && !needsRetry ? audio : undefined;
  let actionLabel = label;
  if (needsRetry) actionLabel = t`重试试听`;
  else if (playing)
    actionLabel = t({ message: "暂停", comment: "试听播放器暂停按钮" });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopInline(owner);
    };
  }, [owner, stopInline]);

  async function toggle() {
    if (isLoading || disabled || (!audioId && !loadAudio)) return;
    const isCurrentRequest = reservePlayback();
    if (!recording) setLoading(true);
    setFailed(false);
    try {
      // A released reference may already have expired. Only the active
      // playback session still owns a reusable media lease.
      const id = audioId ?? (recording ? current : await loadAudio?.());
      if (!id) return;
      if (!mounted.current || !isCurrentRequest()) {
        if (!audioId && !recording) await discardUnusedAudio(id);
        return;
      }
      if (!audioId) setResolved(id);
      await toggleInline(
        owner,
        id,
        name,
        onStarted ? () => onStarted(id) : undefined,
      );
    } catch {
      if (mounted.current && isCurrentRequest()) {
        setResolved(null);
        setFailed(true);
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  if (variant === "compact") {
    return (
      <div className={cn("min-w-0", className)}>
        <Button
          type="button"
          data-static-press=""
          size="sm"
          variant={playing ? "secondary" : "ghost"}
          disabled={disabled || isLoading}
          title={needsRetry ? t`重试试听` : undefined}
          onClick={() => void toggle()}
        >
          <AuditionIcon
            loading={isLoading}
            retry={needsRetry}
            playing={playing}
          />
          {actionLabel}
          {recording && (
            <PlaybackTime
              compact
              media={recording.media}
              duration={recording.waveform.duration}
            />
          )}
        </Button>
        {needsRetry && (
          <span className="sr-only" role="status">{t`播放失败`}</span>
        )}
      </div>
    );
  }

  const icon = variant === "icon";
  const row = variant === "row";
  const showActionLabel = !icon && !recording && !needsRetry;
  const iconVariant = playing ? "default" : icon ? "secondary" : "outline";
  const controlLabel =
    recording &&
    !playing &&
    !recording.media.ended &&
    recording.media.currentTime > 0
      ? t`继续播放`
      : actionLabel;
  return (
    <div
      data-slot="voice-inline-player"
      data-playing={playing ? "true" : "false"}
      className={cn(
        "flex min-w-0 items-center",
        icon
          ? "gap-1"
          : row
            ? "w-full max-w-68 gap-1.5"
            : "gap-2.5 rounded-lg border px-2.5 py-2 transition-colors",
        !icon && !row && "border-border/70 bg-muted/35",
        !icon && !row && isActive && "border-primary/30 bg-muted/60",
        !icon && !row && needsRetry && "border-destructive/30 bg-destructive/5",
        className,
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              data-static-press=""
              size={showActionLabel ? "sm" : icon ? "icon" : "icon-sm"}
              variant={showActionLabel ? "secondary" : iconVariant}
              className={
                showActionLabel
                  ? "max-w-full min-w-0 gap-1.5"
                  : "shrink-0 rounded-full"
              }
              disabled={disabled || isLoading}
              aria-label={controlLabel}
              onClick={() => void toggle()}
            />
          }
        >
          <AuditionIcon
            loading={isLoading}
            retry={needsRetry}
            playing={playing}
            iconOnly={icon}
          />
          {showActionLabel && <span className="truncate">{label}</span>}
        </TooltipTrigger>
        {!showActionLabel && <TooltipContent>{controlLabel}</TooltipContent>}
      </Tooltip>
      {needsRetry && (
        <span
          role="status"
          className="min-w-0 flex-1 truncate text-xs text-destructive"
        >
          {t`播放失败`}
        </span>
      )}
      {!icon && recording && (
        <>
          {showLabel && (
            <span className="shrink-0 text-xs font-medium text-foreground">
              {label}
            </span>
          )}
          <PlaybackTime
            media={recording.media}
            duration={recording.waveform.duration}
            disabled={disabled}
          />
        </>
      )}
    </div>
  );
}

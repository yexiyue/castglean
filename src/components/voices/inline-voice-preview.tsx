import { useLingui } from "@lingui/react/macro";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  LoaderCircleIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useVoicePlayer } from "./voice-player";

const IDLE_WAVEFORM_BARS = [
  0.22, 0.34, 0.48, 0.32, 0.58, 0.72, 0.46, 0.3, 0.52, 0.68, 0.84, 0.6, 0.38,
  0.26, 0.44, 0.64, 0.76, 0.5, 0.36, 0.56, 0.7, 0.48, 0.3, 0.42, 0.62, 0.74,
  0.52, 0.34, 0.46, 0.36, 0.28, 0.2,
];
const WAVEFORM_BAR_KEYS = IDLE_WAVEFORM_BARS.map((_, slot) => `bar-${slot}`);

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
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
  variant?: "player" | "compact";
  showLabel?: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const {
    activeId,
    playingId,
    loadingId,
    reserveInline,
    toggleInline,
    stopInline,
    inlineErrorId,
    currentTime,
    duration,
    peaks,
    seek,
  } = useVoicePlayer();
  const mounted = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const [resolved, setResolved] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = audioId ?? resolved;
  const isActive = !!current && current === activeId;
  const isLoading = loading || (!!current && current === loadingId);
  const needsRetry = failed || (!!current && current === inlineErrorId);
  const playing = !!current && current === playingId;
  const progress =
    isActive && duration > 0
      ? Math.min(1, Math.max(0, currentTime / duration))
      : 0;
  const bars = isActive && peaks ? peaks : IDLE_WAVEFORM_BARS;
  const actionLabel = needsRetry
    ? t`重试试听`
    : playing
      ? t({ message: "暂停", comment: "试听播放器暂停按钮" })
      : label;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (activeIdRef.current) stopInline(activeIdRef.current);
    };
  }, [stopInline]);

  async function toggle() {
    if (isLoading || disabled || (!audioId && !loadAudio)) return;
    const isCurrentRequest = reserveInline();
    setLoading(true);
    setFailed(false);
    try {
      // The host can replace the asset referenced by a result. Resolve it
      // again on retry, but reuse the active lease when pausing/resuming.
      const id =
        audioId ??
        (current === inlineErrorId ? null : current) ??
        (await loadAudio?.());
      if (!mounted.current || !isCurrentRequest() || !id) return;
      activeIdRef.current = id;
      if (!audioId) setResolved(id);
      await toggleInline(id, name, onStarted ? () => onStarted(id) : undefined);
    } catch {
      if (mounted.current && isCurrentRequest()) {
        setResolved(null);
        setFailed(true);
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  function handleTrackPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || isLoading) return;
    if (!isActive || !current || duration <= 0) {
      void toggle();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const fraction = Math.min(
      1,
      Math.max(0, (event.clientX - rect.left) / rect.width),
    );
    seek(current, fraction);
  }

  function handleTrackKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || !isActive || !current || duration <= 0) return;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      seek(current, Math.min(1, progress + 0.05));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      seek(current, Math.max(0, progress - 0.05));
    } else if (event.key === "Home") {
      event.preventDefault();
      seek(current, 0);
    } else if (event.key === "End") {
      event.preventDefault();
      seek(current, 1);
    }
  }

  if (variant === "compact") {
    return (
      <div className={cn("min-w-0", className)}>
        <Button
          type="button"
          size="sm"
          variant={playing ? "secondary" : "ghost"}
          disabled={disabled || isLoading}
          title={needsRetry ? t`重试试听` : undefined}
          onClick={() => void toggle()}
        >
          {isLoading ? (
            <LoaderCircleIcon
              aria-hidden
              className="motion-safe:animate-spin"
            />
          ) : needsRetry ? (
            <RotateCcwIcon aria-hidden />
          ) : playing ? (
            <PauseIcon aria-hidden />
          ) : (
            <PlayIcon aria-hidden />
          )}
          {actionLabel}
          {isActive && duration > 0 && (
            <span className="ml-1 text-xs text-muted-foreground tabular-nums">
              {formatTime(currentTime)}
            </span>
          )}
        </Button>
        {needsRetry && (
          <span className="sr-only" role="status">{t`播放失败`}</span>
        )}
      </div>
    );
  }

  return (
    <div
      data-slot="voice-inline-player"
      data-playing={playing ? "true" : "false"}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors",
        needsRetry
          ? "border-destructive/30 bg-destructive/5"
          : isActive
            ? "border-primary/30 bg-muted/60"
            : "border-border/70 bg-muted/35",
        className,
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant={playing ? "default" : "outline"}
              className="shrink-0 rounded-full"
              disabled={disabled || isLoading}
              aria-label={actionLabel}
              onClick={() => void toggle()}
            />
          }
        >
          {isLoading ? (
            <LoaderCircleIcon
              aria-hidden
              className="motion-safe:animate-spin"
            />
          ) : needsRetry ? (
            <RotateCcwIcon aria-hidden />
          ) : playing ? (
            <PauseIcon aria-hidden />
          ) : (
            <PlayIcon aria-hidden />
          )}
        </TooltipTrigger>
        <TooltipContent>{actionLabel}</TooltipContent>
      </Tooltip>
      {needsRetry ? (
        <span className="min-w-0 flex-1 truncate text-xs text-destructive">
          {t`播放失败`}
        </span>
      ) : (
        <>
          {showLabel && (
            <span className="shrink-0 text-xs font-medium text-foreground">
              {label}
            </span>
          )}
          <div
            role="slider"
            tabIndex={isActive && duration > 0 && !disabled ? 0 : -1}
            aria-label={t({
              comment: "试听播放器可用键盘调整的时间进度",
              message: "播放进度",
            })}
            aria-disabled={!isActive || duration <= 0 || disabled}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            aria-valuetext={
              isActive && duration > 0
                ? `${formatTime(currentTime)} / ${formatTime(duration)}`
                : undefined
            }
            onPointerDown={handleTrackPointerDown}
            onKeyDown={handleTrackKeyDown}
            className={cn(
              "flex h-6 min-w-0 flex-1 items-center gap-0.5 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              !disabled && "cursor-pointer",
            )}
          >
            {bars.map((height, index) => {
              const threshold = (index + 0.5) / bars.length;
              const played = isActive && duration > 0 && threshold <= progress;
              return (
                <span
                  key={WAVEFORM_BAR_KEYS[index] ?? `bar-${height}`}
                  className={cn(
                    "min-w-0 flex-1 rounded-full transition-colors",
                    played
                      ? "bg-primary"
                      : isActive
                        ? "bg-muted-foreground/30"
                        : "bg-muted-foreground/20",
                  )}
                  style={{ height: `${Math.round(height * 100)}%` }}
                />
              );
            })}
          </div>
          {isActive && duration > 0 ? (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          ) : isLoading ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {t({ comment: "试听波形播放器准备中", message: "正在加载音频…" })}
            </span>
          ) : null}
        </>
      )}
      {needsRetry && (
        <span className="sr-only" role="status">{t`播放失败`}</span>
      )}
    </div>
  );
}

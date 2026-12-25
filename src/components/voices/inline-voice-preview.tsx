import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { AudioSeekBar } from "@/components/audio-seek-bar";
import { DownloadIcon, LoaderCircleIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { commands, type VoiceAudioFormat } from "@/lib/bindings";
import { formatClock } from "@/lib/chapter-playback";
import { cn } from "@/lib/utils";
import { AuditionIcon } from "./audition-icon";
import { discardUnusedAudio, useVoicePlayer } from "./voice-player";

const EXPORT_FORMATS: readonly {
  format: VoiceAudioFormat;
  label: string;
  ext: string;
}[] = [
  { format: "wav", label: "WAV", ext: ".wav" },
  { format: "mp3", label: "MP3", ext: ".mp3" },
  { format: "flac", label: "FLAC", ext: ".flac" },
  { format: "ogg", label: "OGG", ext: ".ogg" },
];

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
  duration,
  onStarted,
  disabled,
  variant = "player",
  showLabel = false,
  allowExport,
  className,
}: {
  label: string;
  name: string;
  audioId?: string;
  loadAudio?: () => Promise<string>;
  duration?: number | null;
  onStarted?: (audioId: string) => void;
  disabled?: boolean;
  variant?: "player" | "compact" | "row" | "icon";
  showLabel?: boolean;
  allowExport?: boolean;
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
  const [exporting, setExporting] = useState(false);
  const [knownDuration, setKnownDuration] = useState<{
    id: string;
    duration: number;
  } | null>(null);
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
    const measured = recording?.waveform.duration;
    if (current && measured && measured > 0) {
      setKnownDuration({ id: current, duration: measured });
    }
  }, [current, recording?.waveform.duration]);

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

  async function exportAudio(format: VoiceAudioFormat) {
    if (exporting || disabled || (!audioId && !loadAudio)) return;
    setExporting(true);
    let transientId: string | null = null;
    try {
      const id =
        audioId ??
        (recording && current
          ? current
          : await loadAudio?.().then((loaded) => {
              transientId = loaded;
              return loaded;
            }));
      if (!id) return;
      const saved = await commands.exportVoiceAudio(id, name, format);
      if (saved && mounted.current) {
        toast.add({
          type: "success",
          title: t({
            message: `已导出「${saved}」`,
            comment: "试听音频导出成功提示",
          }),
        });
      }
    } catch {
      if (mounted.current) {
        toast.add({
          type: "error",
          title: t({
            message: "导出音频失败",
            comment: "试听音频导出失败提示",
          }),
        });
      }
    } finally {
      if (transientId) await discardUnusedAudio(transientId);
      if (mounted.current) setExporting(false);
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
  const iconVariant = playing ? "default" : icon ? "secondary" : "outline";
  const controlLabel =
    recording &&
    !playing &&
    !recording.media.ended &&
    recording.media.currentTime > 0
      ? t`继续播放`
      : actionLabel;
  const effectiveDuration =
    recording?.waveform.duration ??
    (knownDuration && knownDuration.id === current
      ? knownDuration.duration
      : null) ??
    (duration && duration > 0 ? duration : 0);
  const canExport =
    (allowExport ?? !icon) && (Boolean(audioId) || Boolean(loadAudio));
  return (
    <div
      data-slot="voice-inline-player"
      data-playing={playing ? "true" : "false"}
      className={cn(
        "flex min-w-0 items-center",
        icon
          ? "gap-1"
          : row
            ? "w-full max-w-68 gap-2 py-0.5"
            : "w-full gap-2.5 py-0.5",
        className,
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              data-static-press=""
              data-slot="voice-play-button"
              size={icon ? "icon" : "icon-sm"}
              variant={iconVariant}
              className={cn(
                "shrink-0 rounded-full",
                !playing && !icon && "bg-background",
              )}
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
          />
        </TooltipTrigger>
        <TooltipContent>{controlLabel}</TooltipContent>
      </Tooltip>
      {!icon && showLabel && (
        <span className="shrink-0 text-xs font-medium text-foreground">
          {label}
        </span>
      )}
      {needsRetry && (
        <span
          role="status"
          className="min-w-0 flex-1 truncate text-xs text-destructive"
        >
          {t`播放失败`}
        </span>
      )}
      {!icon &&
        !needsRetry &&
        (recording ? (
          <PlaybackTime
            media={recording.media}
            duration={recording.waveform.duration}
            disabled={disabled}
          />
        ) : (
          <AudioSeekBar
            inline
            time={0}
            duration={effectiveDuration}
            disabled
            onSeek={() => {}}
          />
        ))}
      {canExport && (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      data-static-press=""
                      data-slot="voice-export-button"
                      size="icon-xs"
                      variant="ghost"
                      className="shrink-0 text-muted-foreground hover:text-foreground"
                      disabled={disabled || exporting}
                      aria-label={t({
                        message: "导出音频",
                        comment: "导出试听音频按钮",
                      })}
                    />
                  }
                />
              }
            >
              {exporting ? (
                <LoaderCircleIcon
                  aria-hidden
                  className="motion-safe:animate-spin"
                />
              ) : (
                <DownloadIcon aria-hidden />
              )}
            </TooltipTrigger>
            <TooltipContent>
              <Trans comment="导出试听音频提示">导出音频</Trans>
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-36">
            {EXPORT_FORMATS.map((item) => (
              <DropdownMenuItem
                key={item.format}
                disabled={exporting}
                onClick={() => void exportAudio(item.format)}
              >
                <span className="font-medium">{item.label}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {item.ext}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

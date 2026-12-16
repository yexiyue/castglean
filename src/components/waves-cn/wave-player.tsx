// Adapted from waves-cn Wave Player (MIT):
// https://github.com/Ziane-Badreddine/waves-cn
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type AppIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  VolumeIcon,
  VolumeOffIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatClock } from "@/lib/chapter-playback";
import { useWavePlayer, type WavePlayerOptions } from "@/lib/wave-cn";

export type WavePlayerProps = WavePlayerOptions;

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2];

function WavePlayerAction({
  icon: Icon,
  label,
  onClick,
  disabled,
  primary = false,
}: {
  icon: AppIcon;
  label: string;
  onClick: () => void;
  disabled: boolean;
  primary?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size={primary ? "icon-lg" : "icon-sm"}
            variant={primary ? "default" : "ghost"}
            disabled={disabled}
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent side={primary ? "inline-end" : "bottom"}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export default function WavePlayer({
  src,
  media,
  peaks,
  duration,
  onError,
}: WavePlayerProps) {
  const { t } = useLingui();
  const player = useWavePlayer({ src, media, peaks, duration, onError });
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-4">
        <WavePlayerAction
          primary
          icon={player.isPlaying ? PauseIcon : PlayIcon}
          disabled={!player.isReady}
          onClick={player.togglePlay}
          label={
            player.isPlaying
              ? t({ comment: "试听播放器暂停按钮", message: "暂停" })
              : t({ comment: "试听播放器播放按钮", message: "播放" })
          }
        />
        <div className="min-w-0 flex-1">
          <div className="relative h-12">
            {!player.isReady && <Skeleton className="absolute inset-0" />}
            <div ref={player.container} />
          </div>
        </div>
        <span className="min-w-24 text-right text-xs text-muted-foreground tabular-nums">
          {formatClock(player.currentTime)} / {formatClock(duration)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <WavePlayerAction
          icon={RotateCcwIcon}
          disabled={!player.isReady}
          label={t({
            comment: "试听播放器回到音频开头",
            message: "从头播放",
          })}
          onClick={player.restart}
        />
        <Slider
          className="min-w-24 flex-1"
          value={[player.progress]}
          min={0}
          max={1}
          step={0.001}
          getAriaValueText={(_, value) =>
            `${formatClock(value * duration)} / ${formatClock(duration)}`
          }
          disabled={!player.isReady}
          onValueChange={(value) =>
            player.seek(Array.isArray(value) ? value[0] : value)
          }
          aria-label={t({
            comment: "试听播放器可用键盘调整的时间进度",
            message: "播放进度",
          })}
        />
        <Select
          value={player.rate}
          onValueChange={(next) => {
            if (next === null) return;
            player.setRate(next);
          }}
        >
          <SelectTrigger
            size="sm"
            disabled={!player.isReady}
            aria-label={t({
              comment: "试听播放器播放速度选项",
              message: "播放速度",
            })}
          >
            <SelectValue>{player.rate}×</SelectValue>
          </SelectTrigger>
          <SelectContent side="top">
            <SelectGroup>
              {PLAYBACK_RATES.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}×
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <div className="flex w-28 items-center gap-2">
          <WavePlayerAction
            icon={player.isMuted ? VolumeOffIcon : VolumeIcon}
            disabled={!player.isReady}
            onClick={player.toggleMute}
            label={
              player.isMuted
                ? t({ comment: "试听播放器恢复声音", message: "取消静音" })
                : t({ comment: "试听播放器关闭声音", message: "静音" })
            }
          />
          <Slider
            value={[player.isMuted ? 0 : player.volume]}
            min={0}
            max={1}
            step={0.01}
            getAriaValueText={(_, value) => `${Math.round(value * 100)}%`}
            disabled={!player.isReady}
            onValueChange={(value) =>
              player.setVolume(Array.isArray(value) ? value[0] : value)
            }
            aria-label={t({ comment: "试听播放器音量滑块", message: "音量" })}
          />
        </div>
        <span className="sr-only" role="status">
          {!player.isReady && (
            <Trans comment="试听波形播放器准备中">正在加载音频…</Trans>
          )}
        </span>
      </div>
    </div>
  );
}

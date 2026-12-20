import {
  AudioWaveformIcon,
  LoaderCircleIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
} from "@/components/icons";

export function AuditionIcon({
  playing,
  loading,
  retry = false,
  iconOnly = false,
}: {
  playing: boolean;
  loading: boolean;
  retry?: boolean;
  iconOnly?: boolean;
}) {
  if (loading)
    return (
      <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" />
    );
  if (retry) return <RotateCcwIcon aria-hidden />;
  if (playing) return <PauseIcon aria-hidden data-slot="audition-pause" />;
  if (iconOnly) return <PlayIcon aria-hidden data-slot="audition-play" />;
  return <AudioWaveformIcon aria-hidden data-slot="audition-waveform" />;
}

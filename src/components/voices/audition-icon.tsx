import {
  AudioWaveformIcon,
  LoaderCircleIcon,
  PauseIcon,
  RotateCcwIcon,
} from "@/components/icons";

export function AuditionIcon({
  playing,
  loading,
  retry = false,
}: {
  playing: boolean;
  loading: boolean;
  retry?: boolean;
}) {
  if (loading)
    return (
      <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" />
    );
  if (retry) return <RotateCcwIcon aria-hidden />;
  if (playing) return <PauseIcon aria-hidden data-slot="audition-pause" />;
  return <AudioWaveformIcon aria-hidden data-slot="audition-waveform" />;
}

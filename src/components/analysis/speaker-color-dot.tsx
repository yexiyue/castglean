export function SpeakerColorDot({ color }: { color: number | undefined }) {
  if (color === undefined) return null;
  return (
    <span
      aria-hidden="true"
      data-slot="speaker-color-dot"
      data-speaker-color={color}
      className="inline-block size-2 shrink-0 rounded-full bg-(--speaker-color) speaker-color"
    />
  );
}

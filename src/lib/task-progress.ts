/** Snapshot of one measured phase. Missing or inconsistent counters are never zero percent. */
export function taskProgress(
  current: number | null | undefined,
  total: number | null | undefined,
) {
  const measured =
    current != null &&
    Number.isFinite(current) &&
    current >= 0 &&
    total != null &&
    Number.isFinite(total) &&
    total > 0 &&
    current <= total;
  return measured
    ? { value: current, max: total, percent: (current * 100) / total }
    : { value: null, max: 100, percent: null };
}

export function progressText(percent: number | null, locale: string) {
  if (percent == null) return null;
  if (percent > 0 && percent < 0.1) return "<0.1%";
  // Leave 100% for a host-reported complete phase.
  const visible = percent > 99.9 && percent < 100 ? 99.9 : percent;
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(visible / 100);
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import {
  commands,
  type DownloadStrategy,
  type SourceReport,
} from "@/lib/bindings";

export function useDownloadDraft() {
  const [value, setValue] = useState<DownloadStrategy | null>(null);
  const [address, setAddress] = useState<string>();
  const reset = useCallback(() => {
    setValue(null);
    setAddress(undefined);
  }, []);
  return {
    value,
    edited: value !== null,
    address,
    reset,
    select(next: DownloadStrategy) {
      setValue(next);
      if (next.kind === "custom") setAddress(next.endpoint);
    },
  };
}

function validAddress(value: string) {
  try {
    const url = new URL(value);
    return (
      /^https?:\/\//i.test(value) &&
      !url.username &&
      !url.password &&
      !/[?#]/.test(value)
    );
  } catch {
    return false;
  }
}

export function useDownloadStrategy(
  draft: ReturnType<typeof useDownloadDraft>,
  saved: DownloadStrategy | undefined,
  active: boolean,
) {
  const input = useRef<HTMLInputElement>(null);
  const value = draft.value ?? saved;
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<{
    value: DownloadStrategy;
    revision: number;
    report: SourceReport | null;
  }>();
  const invalid =
    value?.kind === "custom" && !validAddress(value.endpoint.trim());
  const strategy = useMemo(
    () =>
      value?.kind === "custom"
        ? { ...value, endpoint: value.endpoint.trim() }
        : value,
    [value],
  );
  useEffect(() => {
    setResult(undefined);
    if (!active || !value || !strategy || invalid) return;
    let ignore = false;
    const timer = setTimeout(
      async () => {
        const report = await commands
          .probeDownloadStrategy(strategy)
          .catch(() => null);
        if (!ignore) setResult({ value, revision, report });
      },
      value.kind === "custom" ? 350 : 0,
    );
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [active, value, strategy, invalid, revision]);
  const report =
    result?.value === value && result?.revision === revision
      ? result?.report
      : undefined;
  const checking = active && !!value && !invalid && report === undefined;
  const dirty =
    !!saved &&
    !!draft.value &&
    (strategy?.kind !== saved.kind ||
      (strategy.kind === "mirror" &&
        saved.kind === "mirror" &&
        strategy.mirror !== saved.mirror) ||
      (strategy.kind === "custom" &&
        saved.kind === "custom" &&
        strategy.endpoint !== saved.endpoint));
  const fixed = value?.kind !== "auto";
  const probe = fixed ? report?.sources[0] : undefined;
  const unavailable =
    report === null ||
    (fixed
      ? !!probe && (!probe.reachable || probe.rateLimited)
      : report && !report.recommendedEndpoint);
  return {
    value,
    strategy,
    dirty,
    input,
    invalid,
    report,
    probe,
    checking,
    unavailable,
    blocked: invalid || (dirty && fixed && (checking || !!unavailable)),
    recheck: () => {
      if (!strategy || checking || invalid) return;
      captureAnalyticsEvent("download_source_rechecked", {
        strategy: strategy.kind,
      });
      refresh((n) => n + 1);
    },
    select: draft.select,
    address: draft.address ?? (saved?.kind === "custom" ? saved.endpoint : ""),
  };
}

import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { CircleCheckIcon, TriangleAlertIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  commands,
  type EndpointProbe,
  type PreflightReport,
} from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";
import { cn } from "@/lib/utils";

export const OFFICIAL_ENDPOINT = "https://huggingface.co";
// Keep the current choices available before the first report, even if preflight fails.
const initialSources = [
  { id: "official", endpoint: OFFICIAL_ENDPOINT },
  { id: "mirror", endpoint: "https://hf-mirror.com" },
];

export function sourceChoice(
  endpoint: string | null | undefined,
  report: PreflightReport | null,
): string | null {
  if (!endpoint) return null;
  const sources = report?.sources ?? initialSources;
  try {
    const url = new URL(endpoint);
    return (
      sources.find((source) => url.href === `${source.endpoint}/`)?.endpoint ??
      "custom"
    );
  } catch {
    return "custom";
  }
}

export function sourceMode(choice: string | null) {
  if (!choice) return null;
  if (choice === "custom") return "custom";
  return choice === OFFICIAL_ENDPOINT ? "official" : "mirror";
}

export function sourceHost(endpoint: string | null) {
  return endpoint ? new URL(endpoint).host : "—";
}

function ProbeStatus({
  probe,
  loading,
}: {
  probe: EndpointProbe | null | undefined;
  loading: boolean;
}) {
  if (loading) {
    return (
      <span className="text-xs text-muted-foreground">
        <Trans>正在探测连通性…</Trans>
      </span>
    );
  }
  if (!probe) return null;
  if (probe.reachable) {
    return (
      <span className="flex items-center gap-1.5 text-xs">
        {probe.rateLimited ? (
          <>
            <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
            <Trans>被限流</Trans>
          </>
        ) : (
          <>
            <CircleCheckIcon aria-hidden="true" className="size-3.5" />
            <Trans>连接正常</Trans>
          </>
        )}
        {probe.latencyMs != null && (
          <span className="text-muted-foreground tabular-nums">
            {probe.latencyMs} ms
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-xs text-warning-foreground">
      <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
      <Trans>当前网络不可达</Trans>
    </span>
  );
}

function useCustomProbe(endpoint: string | null) {
  const [probe, setProbe] = useState<EndpointProbe | null>(null);
  useEffect(() => {
    setProbe(null);
    if (!desktop || !endpoint) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await commands.setupProbeEndpoint(endpoint);
        if (!cancelled) setProbe(result);
      } catch {
        if (!cancelled)
          setProbe({
            id: "custom",
            endpoint,
            reachable: false,
            rateLimited: false,
            latencyMs: null,
          });
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [endpoint]);
  return probe?.endpoint === endpoint ? probe : null;
}

interface SetupDownloadSourcesProps {
  report: PreflightReport | null;
  loading: boolean;
  selected: string | null;
  custom: string;
  invalid: boolean;
  onSelect: (source: string) => void;
  onEdit: (draft: string) => void;
}

export function SetupDownloadSources({
  report,
  loading,
  selected,
  custom,
  invalid,
  onSelect,
  onEdit,
}: SetupDownloadSourcesProps) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const editing = selected === "custom";
  const customProbe = useCustomProbe(
    editing && !invalid && !loading ? custom.trim() : null,
  );
  const rows = (report?.sources ?? initialSources).map((source, index) => ({
    id: source.id,
    value: source.endpoint,
    label: source.id === "official" ? t`官方源` : t`社区镜像`,
    description:
      source.id === "official"
        ? t`需要能直接访问官方站点。`
        : t`第三方公益镜像，下载请求会经过它。`,
    probe: report?.sources[index] ?? null,
    pending: loading,
  }));
  rows.push({
    id: "custom",
    value: "custom",
    label: t`自定义镜像`,
    description: t`填写兼容 Hugging Face 接口的镜像地址。`,
    probe: customProbe,
    pending: editing && desktop && !invalid && !customProbe,
  });
  return (
    <>
      <RadioGroup
        value={selected}
        onValueChange={(value) => {
          if (typeof value !== "string") return;
          onSelect(value);
          if (value === "custom")
            requestAnimationFrame(() =>
              input.current?.scrollIntoView({ block: "nearest" }),
            );
        }}
        className="divide-y divide-border/60 border-y border-border/60"
        aria-label={t`Hugging Face 端点`}
      >
        {rows.map((row) => (
          <FieldLabel
            key={row.id}
            htmlFor={`setup-endpoint-${row.id}`}
            className={cn(
              "flex w-full cursor-pointer items-start gap-3.5 px-1 py-3.5 text-left",
              selected === row.value ? "bg-muted/40" : "hover:bg-muted/20",
            )}
          >
            <RadioGroupItem
              id={`setup-endpoint-${row.id}`}
              value={row.value}
              className="mt-0.5"
            />
            <span className="min-w-0 flex-1 space-y-1.5">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {row.label}
                {row.id !== "custom" && (
                  <span className="font-mono text-xs font-normal text-muted-foreground">
                    {sourceHost(row.value)}
                  </span>
                )}
                {!loading && report?.recommendedEndpoint === row.value && (
                  <Badge variant="secondary">
                    <Trans>推荐</Trans>
                  </Badge>
                )}
              </span>
              <span className="block text-xs leading-5 text-muted-foreground">
                {row.description}
              </span>
            </span>
            <span className="shrink-0 self-center">
              <ProbeStatus probe={row.probe} loading={row.pending} />
            </span>
          </FieldLabel>
        ))}
      </RadioGroup>
      {editing && (
        <Input
          ref={input}
          id="setup-custom-endpoint"
          className="mt-2 scroll-mb-16"
          value={custom}
          aria-invalid={invalid && !!custom}
          onChange={(event) => onEdit(event.target.value)}
          placeholder="https://hf-mirror.com"
          aria-label={t`自定义镜像地址`}
        />
      )}
      {report && !loading && !report.recommendedEndpoint && !editing && (
        <p role="alert" className="mt-2 text-sm text-warning-foreground">
          <Trans>
            当前没有可用的下载源，模型下载会失败。请检查网络或使用自定义镜像。
          </Trans>
        </p>
      )}
    </>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { CircleCheckIcon, TriangleAlertIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  commands,
  type EndpointProbe,
  type PreflightReport,
} from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";

export const OFFICIAL_ENDPOINT = "https://huggingface.co";
// Keep the current choices available before the first report, even if preflight fails.
const initialSources = [
  { id: "official", endpoint: OFFICIAL_ENDPOINT },
  { id: "mirror", endpoint: "https://hf-mirror.com" },
  { id: "mirror_net", endpoint: "https://hf-mirror.net" },
];

// Explicit shortcuts for anonymous custom endpoints. The host only probes
// a candidate after selection and never uses one for automatic fallback.
const manualMirrors = [
  { label: "HF Mirror Beta", endpoint: "https://beta.hf-mirror.com" },
];

export function sourceChoice(
  endpoint: string | null | undefined,
  report: PreflightReport | null,
): string | null {
  if (!endpoint) return null;
  const sources = [...(report?.sources ?? initialSources), ...manualMirrors];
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
      <span
        className="flex items-center gap-1.5 text-xs data-limited:text-warning-foreground"
        data-limited={probe.rateLimited || undefined}
      >
        {probe.rateLimited ? (
          <>
            <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
            <Trans>被限流</Trans>
          </>
        ) : probe.sampleVerified === false ? (
          <Trans>样本未验证</Trans>
        ) : (
          <>
            <CircleCheckIcon aria-hidden="true" className="size-3.5" />
            {probe.sampleVerified ? (
              <Trans>样本已验证</Trans>
            ) : (
              <Trans>入口可达</Trans>
            )}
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

function useSelectedProbe(endpoint: string | null) {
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

const endpointSchema = z
  .string()
  .trim()
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      !value.includes("?") &&
      !value.includes("#")
    );
  });

// A missing draft follows the host selection, including a late recommendation.
// Keep the custom text separate so switching presets cannot erase it.
interface SourceSelection {
  input: React.RefObject<HTMLInputElement | null>;
  selected: string | null;
  custom: string;
  endpoint: string | null;
  invalid: boolean;
  automatic: boolean;
  setAutomatic: (enabled: boolean) => void;
  select: (value: string) => void;
  edit: (value: string) => void;
}

export function useDownloadSourceDraft() {
  const input = useRef<HTMLInputElement>(null);
  const form = useForm<{
    selection: string | null;
    custom: string | null;
    automatic: boolean | null;
  }>({
    defaultValues: { selection: null, custom: null, automatic: null },
  });
  const draft = form.watch();
  return {
    edited:
      draft.selection !== null ||
      draft.custom !== null ||
      draft.automatic !== null,
    reset: form.reset,
    resolve(
      saved: string | null | undefined,
      report: PreflightReport | null,
      savedAutomatic?: boolean | null,
    ): SourceSelection {
      const current = sourceChoice(saved, report);
      const selected = draft.selection ?? current;
      const custom =
        draft.custom ?? (current === "custom" ? saved : null) ?? "";
      return {
        input,
        automatic: draft.automatic ?? savedAutomatic ?? true,
        setAutomatic: (enabled) => form.setValue("automatic", enabled),
        selected,
        custom,
        endpoint: selected === "custom" ? custom.trim() : selected,
        invalid:
          selected === "custom" && !endpointSchema.safeParse(custom).success,
        select: (value: string) => form.setValue("selection", value),
        edit: (value: string) => {
          form.setValue("selection", "custom");
          form.setValue("custom", value);
        },
      };
    },
  };
}

export function DownloadSourceSelect({
  report,
  loading,
  source,
  disabled,
  onChange,
  errorId,
}: {
  report: PreflightReport | null;
  loading: boolean;
  source: SourceSelection;
  disabled: boolean;
  onChange: () => void;
  errorId?: string;
}) {
  const { t } = useLingui();
  const hint = useId();
  const trigger = useId();
  const automaticId = useId();
  const automaticHint = useId();
  const { input, selected, custom, invalid } = source;
  const editing = selected === "custom";
  const manual = manualMirrors.some(({ endpoint }) => endpoint === selected);
  const selectedProbe = useSelectedProbe(
    (editing || manual) && !invalid && !loading ? source.endpoint : null,
  );
  const options = (report?.sources ?? initialSources).map((item, index) => ({
    value: item.endpoint,
    label:
      item.id === "official"
        ? t`官方源`
        : item.id === "mirror"
          ? t`社区镜像`
          : item.id === "mirror_net"
            ? "HF Mirror Net"
            : sourceHost(item.endpoint),
    host: sourceHost(item.endpoint),
    probe: report?.sources[index] ?? null,
    pending: loading,
  }));
  for (const mirror of manualMirrors) {
    options.push({
      value: mirror.endpoint,
      label: mirror.label,
      host: sourceHost(mirror.endpoint),
      probe: selected === mirror.endpoint ? selectedProbe : null,
      pending: selected === mirror.endpoint && desktop && !selectedProbe,
    });
  }
  options.push({
    value: "custom",
    label: t`自定义镜像`,
    host: "",
    probe: editing ? selectedProbe : null,
    pending: editing && desktop && !invalid && !selectedProbe,
  });
  const current = options.find((item) => item.value === selected);
  const offline =
    report && !loading && !report.recommendedEndpoint && !editing && !manual;
  return (
    <FieldGroup className="gap-2">
      <Field orientation="responsive" aria-label={t`下载源`}>
        <FieldContent className="min-w-0">
          <FieldLabel htmlFor={trigger}>
            <Trans>下载源</Trans>
          </FieldLabel>
          <FieldDescription
            id={hint}
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
          >
            {current?.host && <span>{current.host}</span>}
            {editing && invalid && (
              <Trans>请输入不含凭据、查询参数或片段的 HTTP/HTTPS 地址。</Trans>
            )}
            <ProbeStatus
              probe={current?.probe}
              loading={current?.pending ?? loading}
            />
          </FieldDescription>
          {editing && !invalid && (
            <span className="text-xs leading-5 text-muted-foreground">
              <Trans>
                支持 Hub 镜像或路径相同的 HTTP
                文件源。样本未验证也可保存，下载时会逐个校验文件。
              </Trans>
            </span>
          )}
          {manual && (
            <span className="text-xs leading-5 text-muted-foreground">
              <Trans>第三方镜像，仅手动选择。限流时不会自动换源。</Trans>
            </span>
          )}
          {!manual && sourceMode(selected) === "mirror" && (
            <span className="text-xs leading-5 text-muted-foreground">
              <Trans>第三方公益镜像，下载请求会经过它。</Trans>
            </span>
          )}
        </FieldContent>
        <div className="min-w-0 shrink-0">
          <Select
            items={options}
            value={selected}
            disabled={disabled}
            onValueChange={(value) => {
              if (!value) return;
              source.select(value);
              onChange();
              if (value === "custom")
                requestAnimationFrame(() => input.current?.focus());
            }}
          >
            <SelectTrigger
              id={trigger}
              className="w-44 max-w-full"
              aria-describedby={hint}
            >
              <SelectValue placeholder={t`选择下载源`} />
            </SelectTrigger>
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="w-[min(26rem,var(--available-width))]"
            >
              <SelectGroup>
                {options.map(({ value, label, host, probe, pending }) => (
                  <SelectItem
                    key={value}
                    value={value}
                    label={label}
                    className="py-2 pr-9 pl-2 *:first:min-w-0 *:first:shrink"
                  >
                    <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 text-left">
                      <span className="flex flex-col gap-0.5">
                        <span className="flex items-center gap-2 font-medium">
                          {label}
                          {!loading &&
                            report?.recommendedEndpoint === value && (
                              <Badge variant="secondary">
                                <Trans>推荐</Trans>
                              </Badge>
                            )}
                        </span>
                        {host && (
                          <span className="text-xs text-muted-foreground">
                            {host}
                          </span>
                        )}
                      </span>
                      {!pending &&
                      !probe &&
                      manualMirrors.some((m) => m.endpoint === value) ? (
                        <span className="text-xs text-muted-foreground">
                          <Trans>选择后探测</Trans>
                        </span>
                      ) : (
                        <ProbeStatus probe={probe} loading={pending} />
                      )}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </Field>
      {editing && (
        <Input
          ref={input}
          className="scroll-mb-16"
          disabled={disabled}
          value={custom}
          aria-invalid={invalid && (!!custom || !!errorId)}
          onChange={(event) => {
            source.edit(event.target.value);
            onChange();
          }}
          placeholder="https://hf-mirror.com"
          aria-label={t`自定义镜像地址`}
          aria-describedby={errorId ? `${hint} ${errorId}` : hint}
          autoComplete="off"
          spellCheck={false}
        />
      )}
      {initialSources.some(({ endpoint }) => endpoint === selected) && (
        <Field orientation="horizontal">
          <FieldContent className="min-w-0">
            <FieldLabel htmlFor={automaticId}>
              <Trans>自动选择权重来源</Trans>
            </FieldLabel>
            <FieldDescription id={automaticHint}>
              <Trans>
                优先从魔搭、GitCode
                或魔乐下载已核对的权重。其他文件仍从上方下载源获取。
              </Trans>
            </FieldDescription>
          </FieldContent>
          <Switch
            id={automaticId}
            aria-describedby={automaticHint}
            disabled={disabled}
            checked={source.automatic}
            onCheckedChange={(enabled) => {
              source.setAutomatic(enabled);
              onChange();
            }}
          />
        </Field>
      )}
      {offline && (
        <p role="alert" className="text-sm text-warning-foreground">
          <Trans>
            当前没有可用的下载源，模型下载会失败。请检查网络或使用自定义镜像。
          </Trans>
        </p>
      )}
    </FieldGroup>
  );
}

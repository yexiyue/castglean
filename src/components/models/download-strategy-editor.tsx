import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { useDownloadStrategy } from "@/hooks/use-download-strategy";
import type { DownloadStrategy, EndpointProbe, Mirror } from "@/lib/bindings";

const mirrors = {
  com: "hf-mirror.com",
  net: "hf-mirror.net",
  beta: "HF Mirror Beta",
} satisfies Record<Mirror, string>;

export function useStrategyLabels() {
  const { t } = useLingui();
  const options = {
    auto: t`自动选择`,
    official: t`仅官方`,
    mirror: t`指定镜像`,
    custom: t`自定义地址`,
  };
  function summary(value?: DownloadStrategy) {
    if (!value) return t`未读取`;
    return value.kind === "mirror"
      ? mirrors[value.mirror]
      : options[value.kind];
  }
  return { options, summary };
}

function useProbeLabel() {
  const { t } = useLingui();
  return (probe: EndpointProbe) => {
    if (probe.rateLimited) return t`已限流`;
    if (!probe.reachable) return t`无法连接`;
    if (probe.sampleVerified === false) return t`样本未验证`;
    return probe.sampleVerified ? t`样本已验证` : t`入口可达`;
  };
}

export function DownloadStrategyEditor({
  source,
  disabled,
  onChange,
  compact = false,
}: {
  source: ReturnType<typeof useDownloadStrategy>;
  disabled: boolean;
  onChange: () => void;
  compact?: boolean;
}) {
  const { t } = useLingui();
  const { options, summary } = useStrategyLabels();
  const probeLabel = useProbeLabel();
  const [editing, setEditing] = useState(!compact);
  const id = useId();
  const { value, report, probe, invalid, checking, unavailable } = source;
  if (!value)
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>尚未读取下载设置</Trans>
      </p>
    );
  const automatic = value.kind === "auto";
  const recommended = report?.recommendedEndpoint;
  const select = (next: DownloadStrategy) => {
    source.select(next);
    onChange();
    if (next.kind === "custom")
      requestAnimationFrame(() => source.input.current?.focus());
  };
  const status = invalid
    ? t`请输入有效的 HTTP 或 HTTPS 地址，不能包含凭据、查询参数或片段。`
    : checking
      ? t`正在检测…`
      : report === null
        ? t`检测失败，请重新检测。`
        : recommended
          ? t`本次可用 · ${new URL(recommended).host}`
          : probe
            ? probeLabel(probe)
            : unavailable
              ? t`暂无可用来源，仍可使用本地模型。`
              : t`未检测`;
  return (
    <section aria-label={t`模型下载`} className="min-w-0 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">
            <Trans>模型下载</Trans>
            {!editing && (
              <span className="ml-3 font-normal">{summary(value)}</span>
            )}
          </h3>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled || checking || invalid}
              onClick={source.recheck}
            >
              <Trans>重新检测</Trans>
            </Button>
            {compact && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-expanded={editing}
                aria-controls={id}
                onClick={() => setEditing(!editing)}
              >
                {editing ? t`收起` : t`更改`}
              </Button>
            )}
          </div>
        </div>
        {editing && (
          <div id={id} className="flex max-w-full flex-wrap items-center gap-2">
            <Select
              items={options}
              value={value.kind}
              disabled={disabled}
              onValueChange={(kind) => {
                if (!kind || kind === value.kind) return;
                if (kind === "custom")
                  select({ kind, endpoint: source.address });
                else if (kind === "mirror") select({ kind, mirror: "com" });
                else select({ kind });
              }}
            >
              <SelectTrigger
                className="w-44 max-w-full"
                aria-label={t`下载策略`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(options).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {value.kind === "mirror" && (
              <Select
                items={mirrors}
                value={value.mirror}
                disabled={disabled}
                onValueChange={(mirror) => {
                  if (mirror) select({ kind: "mirror", mirror });
                }}
              >
                <SelectTrigger
                  className="w-48 max-w-full"
                  aria-label={t`镜像源`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(mirrors).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
      </div>
      {editing && value.kind === "custom" && (
        <Input
          ref={source.input}
          className="min-w-0"
          type="url"
          autoComplete="off"
          spellCheck={false}
          aria-label={t`下载地址`}
          aria-invalid={invalid}
          aria-describedby={`${id}-status`}
          disabled={disabled}
          placeholder="https://example.org/hf"
          value={value.endpoint}
          onChange={(e) => {
            source.select({ kind: "custom", endpoint: e.target.value });
            onChange();
          }}
        />
      )}
      <p
        role="status"
        id={`${id}-status`}
        className="text-sm leading-5 wrap-anywhere data-[warning=true]:text-warning-foreground"
        data-warning={
          !!(unavailable || invalid || probe?.sampleVerified === false)
        }
      >
        {status}
        {!automatic && unavailable && report && (
          <Trans>，请重新检测或更换来源。</Trans>
        )}
      </p>
      <p className="text-xs leading-5 text-muted-foreground">
        {automatic ? (
          <Trans>
            每次下载前会检测官方和第三方镜像，限流时可换源一次。部分文件可能从魔搭、GitCode
            或魔乐下载，完成后会校验。
          </Trans>
        ) : value.kind === "official" ? (
          <Trans>仅使用 Hugging Face 及其关联存储，不自动换源。</Trans>
        ) : value.kind === "mirror" ? (
          <Trans>只使用所选第三方镜像及其关联存储，不自动换源。</Trans>
        ) : (
          <Trans>
            只使用指定地址及其关联存储。支持路径相同的 HTTP
            文件源，样本未验证也可保存。
          </Trans>
        )}
      </p>
      {editing && automatic && report && (
        <Collapsible
          defaultOpen={compact}
          className="space-y-1 text-xs leading-5 text-muted-foreground"
        >
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronDownIcon
              className="size-3 -rotate-90 group-aria-expanded:rotate-0"
              aria-hidden="true"
            />
            <Trans>检测详情</Trans>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="divide-y divide-border/60">
              {report.sources.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap justify-between gap-x-2 py-1"
                >
                  <span>{new URL(item.endpoint).host}</span>
                  <span className="tabular-nums">
                    {probeLabel(item)}
                    {item.latencyMs != null && ` · ${item.latencyMs} ms`}
                  </span>
                </li>
              ))}
            </ul>
            <p>
              <Trans>毫秒数表示入口响应时间，实际下载速度可能不同。</Trans>
            </p>
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}

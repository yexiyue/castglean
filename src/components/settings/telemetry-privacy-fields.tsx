import { Trans } from "@lingui/react/macro";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { desktop } from "@/lib/local-projects";
import { useOnboardingState } from "@/lib/onboarding-state";

interface TelemetryPrivacyFieldsProps {
  variant: "wizard" | "settings";
}

export function TelemetryPrivacyFields({
  variant,
}: TelemetryPrivacyFieldsProps) {
  const {
    telemetry,
    telemetryDisabled,
    telemetryInternal,
    telemetrySaving,
    setTelemetry,
    setInternalInstall,
  } = useOnboardingState();
  const interactive = desktop && !telemetryDisabled && !telemetrySaving;
  const idPrefix =
    variant === "wizard" ? "setup-telemetry" : "settings-telemetry";
  const rowPadding = variant === "wizard" ? "py-3.5" : "py-4";
  // The host flags the process through TALETWILL_ANALYTICS_INTERNAL; the switch then only shows it.
  const internalForced = telemetryInternal && !telemetry.internalInstall;

  const rows = (
    <>
      <Field orientation="responsive" className={rowPadding}>
        <FieldContent>
          <FieldLabel htmlFor={`${idPrefix}-analytics`}>
            <Trans>匿名使用分析</Trans>
          </FieldLabel>
          <FieldDescription>
            <Trans>
              向 PostHog 发送系统版本、整机与 CPU/GPU
              型号、内存分档、引导与收听操作、模型下载与合成耗时。不含序列号、书名或音频。新安装默认开启。
            </Trans>
          </FieldDescription>
        </FieldContent>
        <div className="flex shrink-0 items-center">
          <Switch
            id={`${idPrefix}-analytics`}
            checked={!telemetryDisabled && telemetry.analyticsEnabled}
            disabled={!interactive}
            onCheckedChange={(checked) => {
              void setTelemetry(checked, telemetry.errorReportingEnabled);
            }}
          />
        </div>
      </Field>

      <Field orientation="responsive" className={rowPadding}>
        <FieldContent>
          <FieldLabel htmlFor={`${idPrefix}-errors`}>
            <Trans>自动错误报告</Trans>
          </FieldLabel>
          <FieldDescription>
            <Trans>
              向 PostHog
              发送脱敏错误类型与分类代码，不含正文、路径或凭据。新安装默认开启。
            </Trans>
          </FieldDescription>
        </FieldContent>
        <div className="flex shrink-0 items-center">
          <Switch
            id={`${idPrefix}-errors`}
            checked={!telemetryDisabled && telemetry.errorReportingEnabled}
            disabled={!interactive}
            onCheckedChange={(checked) => {
              void setTelemetry(telemetry.analyticsEnabled, checked);
            }}
          />
        </div>
      </Field>

      {variant === "settings" && (
        <Field orientation="responsive" className={rowPadding}>
          <FieldContent>
            <FieldLabel htmlFor={`${idPrefix}-internal`}>
              <Trans>标记为内部测试安装</Trans>
            </FieldLabel>
            <FieldDescription>
              <Trans>
                为此安装的使用数据加上内部标记，便于在看板中排除开发与测试流量。不改变是否上报。
              </Trans>
            </FieldDescription>
          </FieldContent>
          <div className="flex shrink-0 items-center">
            <Switch
              id={`${idPrefix}-internal`}
              checked={telemetry.internalInstall || internalForced}
              disabled={!interactive || internalForced}
              onCheckedChange={(checked) => {
                void setInternalInstall(checked);
              }}
            />
          </div>
        </Field>
      )}

      <div className={variant === "wizard" ? "py-3" : "pt-3 pb-1"}>
        {telemetryDisabled && (
          <p className="mb-2 text-xs text-muted-foreground">
            <Trans>
              已通过环境变量 TALETWILL_TELEMETRY_DISABLED 强制关闭全部上报。
            </Trans>
          </p>
        )}
        {internalForced && (
          <p className="mb-2 text-xs text-muted-foreground">
            <Trans>
              已通过环境变量 TALETWILL_ANALYTICS_INTERNAL 标记为内部测试安装。
            </Trans>
          </p>
        )}
        <Collapsible className="text-xs text-muted-foreground">
          <CollapsibleTrigger className="cursor-pointer underline-offset-4 select-none hover:text-foreground hover:underline">
            <Trans>查看数据收集边界</Trans>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-2 list-disc space-y-1 pl-4 leading-relaxed">
              <li>
                <Trans>
                  仅使用随机匿名安装 ID，不关联账号、设备序列号或 IP 身份。
                </Trans>
              </li>
              <li>
                <Trans>
                  绝不上报小说正文、书名、章节名、角色名、音频、API Key、HF
                  Token 或本地文件路径。
                </Trans>
              </li>
              <li>
                <Trans>
                  随时可在「设置 →
                  通用」中关闭，关闭后立即停止上报并清空待发队列。
                </Trans>
              </li>
            </ul>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </>
  );

  if (variant === "settings") {
    return rows;
  }

  return (
    <FieldSet className="gap-0">
      <FieldLegend
        variant="label"
        className="mb-2 text-xs font-medium text-muted-foreground"
      >
        <Trans>隐私与产品改进（可选）</Trans>
      </FieldLegend>
      <FieldGroup className="gap-0 divide-y divide-border/60 border-y border-border/60">
        {rows}
      </FieldGroup>
    </FieldSet>
  );
}

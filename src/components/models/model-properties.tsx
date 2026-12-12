import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Property, PropertyGroup } from "@/components/detail-properties";
import { AudioWaveformIcon, CpuIcon } from "@/components/icons";
import type { ModelEntry } from "@/lib/bindings";
import {
  formatBytes,
  missingBytes,
  modelCategory,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";

export function ModelProperties({ entry }: { entry: ModelEntry }) {
  const { t } = useLingui();
  const state = variantOf(entry.resource);
  const pendingResource =
    typeof entry.resource === "string"
      ? null
      : (entry.resource.Missing ??
        entry.resource.Partial ??
        entry.resource.Failed);
  const transfer =
    typeof entry.resource === "string"
      ? null
      : (entry.resource.Downloading ?? entry.resource.Paused);
  const remaining =
    pendingResource?.missing_bytes === null ||
    (state === "Failed" && pendingResource?.missing_bytes === 0) ||
    transfer?.total_bytes === null ||
    (transfer !== null && transfer?.downloaded_bytes === null)
      ? null
      : missingBytes(entry.resource);
  const showPendingSize = !["Ready", "Preparing"].includes(state);
  const supported = (value: boolean) =>
    value ? (
      <span className="font-medium text-foreground">
        {t({ comment: "模型具备此声音能力", message: "支持" })}
      </span>
    ) : (
      <span className="text-muted-foreground">
        {t({ comment: "模型不具备此声音能力", message: "不支持" })}
      </span>
    );
  return (
    <div className="flex flex-col gap-5" data-slot="model-properties">
      <PropertyGroup
        title={<Trans comment="模型计算后端与可用设备分组">运行设备</Trans>}
        icon={CpuIcon}
      >
        <Property
          label={
            <Trans comment="当前机器能用于此模型的计算设备">本机可用</Trans>
          }
        >
          {entry.available_devices
            .map((device) => synthesisDeviceLabel(device))
            .join(" / ") ||
            t({ comment: "没有可用的模型计算设备", message: "无可用设备" })}
        </Property>
        <Property
          secondary
          label={<Trans comment="此应用构建支持的计算设备">构建支持</Trans>}
        >
          {entry.compiled_devices
            .map((device) => synthesisDeviceLabel(device))
            .join(" / ") || "—"}
        </Property>
        {showPendingSize && (
          <Property
            label={<Trans comment="尚需准备的模型资源大小">待准备资源</Trans>}
          >
            <span className="tabular-nums">
              {state === "Paused" &&
              typeof entry.resource !== "string" &&
              entry.resource.Interrupted
                ? "—"
                : formatBytes(remaining)}
            </span>
          </Property>
        )}
      </PropertyGroup>
      {modelCategory(entry) === "speech" && (
        <div className="border-t border-border pt-4">
          <PropertyGroup
            title={<Trans comment="模型的声音功能分组">声音能力</Trans>}
            icon={AudioWaveformIcon}
          >
            <Property
              label={<Trans comment="是否提供预置声音">预置音色</Trans>}
            >
              {entry.capabilities.preset ? (
                <span className="font-medium text-foreground tabular-nums">
                  <Plural
                    value={entry.voices}
                    other="# 个"
                    comment="模型目录中的预置音色数量"
                  />
                </span>
              ) : (
                supported(false)
              )}
            </Property>
            <Property
              label={<Trans comment="是否支持参考录音克隆声音">参考克隆</Trans>}
            >
              {supported(entry.capabilities.reference_cloning)}
            </Property>
            <Property
              label={<Trans comment="是否支持声音风格指令">风格指令</Trans>}
            >
              {supported(entry.capabilities.style)}
            </Property>
          </PropertyGroup>
        </div>
      )}
    </div>
  );
}

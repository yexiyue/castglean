import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Property, PropertyGroup } from "@/components/detail-properties";
import { Disclosure } from "@/components/disclosure";
import { AudioWaveformIcon } from "@/components/icons";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import type { ModelEntry } from "@/lib/bindings";
import {
  analysisCapability,
  formatBytes,
  hasPreparationFeedback,
  missingBytes,
  modelCategory,
  modelId,
  SENSEVOICE_MODEL_ID,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";

export function ModelProperties({ entry }: { entry: ModelEntry }) {
  const { t, i18n } = useLingui();
  const state = variantOf(entry.resource);
  const bytes = missingBytes(entry.resource);
  const remaining = state === "Failed" && bytes === 0 ? null : bytes;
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
    <div className="flex flex-col gap-4" data-slot="model-properties">
      <dl className="flex flex-col gap-2">
        {modelCategory(entry) === "analysis" && (
          <Property label={<Trans>能力</Trans>}>
            {i18n._(analysisCapability(entry))}
          </Property>
        )}
        {entry.purpose === "reference_audio" && entry.technical_spec && (
          <Property label={<Trans>权重来源、大小与许可</Trans>}>
            {entry.technical_spec}
          </Property>
        )}
        {modelId(entry) === SENSEVOICE_MODEL_ID && (
          <>
            <Property label={<Trans>权重来源</Trans>}>
              FunAudioLLM / FunASR, Alibaba Group
              <div className="text-xs text-muted-foreground">
                INT8 · csukuangfj / sherpa-onnx
              </div>
            </Property>
            <Property label={<Trans>权重许可</Trans>}>
              FunASR Model License v1.1
            </Property>
          </>
        )}
        {!hasPreparationFeedback(entry.resource) && (
          <Property label={<Trans>资源状态</Trans>}>
            <ResourceStateBadge resource={entry.resource} />
          </Property>
        )}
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
        {(state === "Missing" || state === "Partial" || state === "Failed") && (
          <Property
            label={<Trans comment="尚需准备的模型资源大小">待准备资源</Trans>}
          >
            <span className="tabular-nums">{formatBytes(remaining)}</span>
          </Property>
        )}
      </dl>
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
      <ModelTechnicalDetails entry={entry} />
    </div>
  );
}

export function ModelTechnicalDetails({ entry }: { entry: ModelEntry }) {
  return (
    <Disclosure title={<Trans>技术详情</Trans>} className="border-t pt-2">
      <dl className="mt-2 flex flex-col gap-2">
        {entry.purpose !== "reference_audio" && entry.technical_spec && (
          <Property secondary label={<Trans>模型规格</Trans>}>
            {entry.technical_spec}
          </Property>
        )}
        <Property secondary label={<Trans>模型标识</Trans>}>
          {entry.backend}/{entry.model || "—"}
        </Property>
        <Property
          secondary
          label={<Trans comment="此应用构建支持的计算设备">构建支持</Trans>}
        >
          {entry.compiled_devices
            .map((device) => synthesisDeviceLabel(device))
            .join(" / ") || "—"}
        </Property>
      </dl>
    </Disclosure>
  );
}

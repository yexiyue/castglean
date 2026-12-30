import { useLingui } from "@lingui/react/macro";
import { ModelSelect } from "@/components/models/model-select";
import type { ModelEntry } from "@/lib/bindings";
import {
  formatBytes,
  missingBytes,
  modelId,
  stateLabel,
  synthesisDeviceLabel,
} from "@/lib/models";
import { auditionDevice } from "@/lib/voice-assignment";

export function AuditionModelSelect({
  id,
  label,
  models,
  recommended,
  value,
  disabled,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  models: ModelEntry[];
  recommended?: string | null;
  value: string | null;
  disabled: boolean;
  placeholder: string;
  onChange: (id: string) => void;
}) {
  const { t } = useLingui();
  const options = models.map((model) => {
    const bytes = missingBytes(model.resource);
    const device = auditionDevice(model);
    const detail = [
      t(stateLabel(model.resource).label),
      bytes != null && bytes > 0 && t`需下载 ${formatBytes(bytes)}`,
      device
        ? model.available_devices.map(synthesisDeviceLabel).join(" / ")
        : t`无可用设备`,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      value: modelId(model),
      label:
        modelId(model) === recommended ? t`${model.name}（推荐）` : model.name,
      detail,
      disabled: !device,
    };
  });
  // Keep an explicit choice in the list during inventory changes. Otherwise
  // Select can fall back to its initial recommendation when an item vanishes.
  if (value && !options.some((option) => option.value === value))
    options.unshift({
      value,
      label: t`已选模型不可用`,
      detail: "",
      disabled: true,
    });
  return (
    <ModelSelect
      id={id}
      className="sm:w-full"
      aria-label={label}
      options={options}
      placeholder={placeholder}
      disabled={disabled || !models.length}
      value={value}
      onChange={onChange}
    />
  );
}

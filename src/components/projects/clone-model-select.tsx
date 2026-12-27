import { Trans, useLingui } from "@lingui/react/macro";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { useCloneRecommendation } from "@/hooks/use-clone-recommendation";
import type {
  LibraryVoice,
  ModelEntry,
  ChapterAudioDeviceChoice,
} from "@/lib/bindings";
import { modelId } from "@/lib/models";
import { auditionDevice, compatibleReference } from "@/lib/voice-assignment";

export function useCloneModelOptions(
  ordered: ModelEntry[],
  asset: LibraryVoice | undefined,
  device: ChapterAudioDeviceChoice | null | undefined,
  saved: string | null,
  model: string | null,
) {
  const { recommended: hint } = useCloneRecommendation(
    !saved && !model ? asset?.duration : null,
  );
  const clones = ordered.filter(
    (entry) =>
      entry.capabilities.reference_cloning &&
      (!asset || compatibleReference(asset, entry)),
  );
  const available = (entry: ModelEntry) =>
    entry.resource === "Ready" && !!auditionDevice(entry, device);
  const recommended =
    clones.find((entry) => modelId(entry) === hint && available(entry)) ??
    clones.find(available);
  const auto =
    recommended ?? clones.find((entry) => auditionDevice(entry, device));
  const active = model ?? saved ?? (auto && modelId(auto));
  const clone = asset
    ? clones.find((entry) => modelId(entry) === active)
    : undefined;
  const canApply = !asset || (!!clone && available(clone));
  return { clones, clone, canApply, active, recommended, saved };
}

export function CloneModelSelect({
  asset,
  options,
  busy,
  device,
  onReady,
  onChange,
}: {
  asset: LibraryVoice;
  options: ReturnType<typeof useCloneModelOptions>;
  busy: boolean;
  device?: ChapterAudioDeviceChoice | null;
  onReady: () => void;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const { clones, clone, canApply, active, recommended, saved } = options;
  return (
    <>
      <FieldLabel className="flex flex-wrap items-center gap-2 text-sm">
        <Trans>朗读模型</Trans>
        <NativeSelect
          aria-label={t`朗读模型`}
          className="min-w-0 flex-1"
          disabled={busy || !clones.length}
          value={active ?? ""}
          onChange={(event) => onChange(event.target.value)}
        >
          {!clone && (
            <option value={active ?? ""}>
              {saved ? t`已选模型不可用` : t`选择朗读模型`}
            </option>
          )}
          {clones.map((entry) => (
            <option
              key={modelId(entry)}
              value={modelId(entry)}
              disabled={!auditionDevice(entry, device)}
            >
              {entry.name}
              {!auditionDevice(entry, device)
                ? t`（设备不支持）`
                : entry.resource !== "Ready"
                  ? t`（需准备）`
                  : entry === recommended && !saved
                    ? t`（推荐）`
                    : ""}
            </option>
          ))}
        </NativeSelect>
      </FieldLabel>
      {clone && auditionDevice(clone, device) && clone.resource !== "Ready" ? (
        <InlineModelPrompt
          entry={clone}
          onReady={onReady}
          description={
            <Trans>准备 {clone.name} 后即可试听并应用此音色。</Trans>
          }
        />
      ) : (
        !canApply && (
          <p className="text-xs text-muted-foreground">
            {!asset.transcript.trim() ? (
              <Trans>请在音色中心补充参考录音的文字。</Trans>
            ) : (
              <Trans>请在模型中心准备兼容的克隆模型，或更换合成设备。</Trans>
            )}
          </p>
        )
      )}
    </>
  );
}

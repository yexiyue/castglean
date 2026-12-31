import { Trans, useLingui } from "@lingui/react/macro";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import type { LibraryVoice } from "@/lib/bindings";
import { resourceLabel } from "@/lib/models";
import type {
  CloneModelOption,
  cloneModelOptions,
} from "@/lib/voice-assignment";

export function CloneModelSelect({
  asset,
  options,
  busy,
  saved,
  onReady,
  onChange,
}: {
  asset: LibraryVoice;
  options: ReturnType<typeof cloneModelOptions>;
  busy: boolean;
  saved: string | null;
  onReady: () => void;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const { choices, current, canApply, active, recommended } = options;

  function suffix(option: CloneModelOption) {
    if (option.status === "unsupported") return t`（设备不支持）`;
    if (option === recommended && !saved) return t`（推荐）`;
    return ` · ${t(resourceLabel(option.entry.resource))}`;
  }

  return (
    <>
      <FieldLabel className="flex flex-wrap items-center gap-2 text-sm">
        <Trans>朗读模型</Trans>
        <NativeSelect
          aria-label={t`朗读模型`}
          className="min-w-0 flex-1"
          disabled={busy || !choices.length}
          value={active ?? ""}
          onChange={(event) => onChange(event.target.value)}
        >
          {!current && (
            <option value={active ?? ""}>
              {saved ? t`已选模型不可用` : t`选择朗读模型`}
            </option>
          )}
          {choices.map((option) => (
            <option
              key={option.id}
              value={option.id}
              disabled={option.status === "unsupported"}
            >
              {option.entry.name}
              {suffix(option)}
            </option>
          ))}
        </NativeSelect>
      </FieldLabel>
      {current?.status === "missing" ? (
        <InlineModelPrompt
          entry={current.entry}
          onReady={onReady}
          description={<Trans>准备完成后即可试听并应用此音色。</Trans>}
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

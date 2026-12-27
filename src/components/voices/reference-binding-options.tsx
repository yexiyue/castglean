import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import {
  type CloneRoute,
  commands,
  type ManualBindingEdit,
  type ModelEntry,
  type ReferenceSet,
} from "@/lib/bindings";
import { formatNarrationCue } from "@/lib/narration-style";
import { referenceLimit, supportsReference } from "@/lib/reference-duration";
import { InlineVoicePreview } from "./inline-voice-preview";
import { versionName } from "./reference-versions-state";

export function defaultReference(set: ReferenceSet) {
  return set.versions.find((version) => version.id === set.default_version);
}

export function referenceBindingEdit(
  id: string,
  model: ModelEntry,
  set: ReferenceSet,
  emotions: boolean,
): ManualBindingEdit {
  const voice = { kind: "library", id } as const;
  const route = { voice, backend: model.backend, model: model.model };
  return set.revision === 0
    ? { type: "bind_clone", ...route }
    : {
        type: "bind_versions",
        ...route,
        expected: set.revision,
        emotions: emotions && set.mappings.length > 0,
      };
}

// A library id and a model alone cannot identify the approved recording.
export function matchesReferenceBinding(
  route: CloneRoute,
  set: ReferenceSet,
  emotions: boolean,
) {
  if (set.revision === 0) return !route.versions;
  const snapshot = route.versions;
  const mappings = emotions ? set.mappings : [];
  return (
    route.fingerprint === set.anchor &&
    snapshot?.revision === set.revision &&
    snapshot.default_version === set.default_version &&
    snapshot.mappings.length === mappings.length &&
    mappings.every(({ cue, version }) =>
      snapshot.mappings.some(
        (row) => row.cue === cue && row.version === version,
      ),
    )
  );
}

export function ReferenceBindingOptions({
  voiceId,
  set,
  current,
  model,
  disabled,
  emotions,
  onEmotionsChange,
}: {
  voiceId: string;
  set: ReferenceSet;
  current?: CloneRoute;
  model?: ModelEntry;
  disabled: boolean;
  emotions: boolean;
  onEmotionsChange: (checked: boolean) => void;
}) {
  const { t, i18n } = useLingui();
  const checkboxId = useId();
  const proposed = defaultReference(set);
  const boundId = current?.versions?.default_version ?? current?.fingerprint;
  const bound = set.versions.find((row) => row.id === boundId);
  const activeMappings = current?.versions?.mappings ?? [];
  const mappings = set.mappings.map(({ cue, version }) => ({
    cue,
    reference: set.versions.find((row) => row.id === version),
  }));
  const limit = model && referenceLimit(model);
  const canMap =
    proposed?.confirmed &&
    mappings.every(
      ({ reference }) => reference?.available && reference.confirmed,
    );
  const compatible =
    model &&
    mappings.every(({ reference }) =>
      supportsReference(model, reference?.duration),
    );
  function preview(version: typeof proposed, label: string, action: string) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted-foreground">{label}</span>
        {version?.available ? (
          <>
            <span className="min-w-0 font-medium wrap-anywhere">
              {versionName(set, version.id)}
            </span>
            <InlineVoicePreview
              key={version.id}
              variant="compact"
              label={action}
              name={versionName(set, version.id)}
              loadAudio={() =>
                commands.previewReferenceVersion(voiceId, version.id)
              }
              disabled={disabled}
            />
          </>
        ) : (
          <span role="alert" className="text-destructive">
            <Trans>参考录音不可用，请在音色中心检查版本。</Trans>
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {boundId &&
        boundId !== set.default_version &&
        preview(bound, t`当前绑定`, t`试听当前版本`)}
      {preview(
        proposed,
        boundId === set.default_version ? t`当前绑定 · 默认版本` : t`默认版本`,
        t`试听默认版本`,
      )}
      {model && mappings.length > 0 && (
        <>
          <FieldLabel htmlFor={checkboxId} className="flex items-start gap-2">
            <Checkbox
              id={checkboxId}
              checked={emotions}
              onCheckedChange={onEmotionsChange}
              disabled={
                disabled || !canMap || !compatible || !proposed?.available
              }
            />
            <Trans>按情绪切换参考版本</Trans>
          </FieldLabel>
          {!canMap ? (
            <p className="text-xs text-muted-foreground">
              <Trans>请先在音色中心试听并确认默认版本和所有情绪版本。</Trans>
            </p>
          ) : !compatible ? (
            <p className="text-xs text-muted-foreground">
              {model.backend === "qwen" ? (
                <Trans>Qwen 要求每个情绪版本的录音时长为 1 至 15 秒。</Trans>
              ) : (
                <Trans>
                  当前模型要求每个情绪版本的录音时长为 1 至 {limit} 秒。
                </Trans>
              )}
            </p>
          ) : emotions ? (
            <ul className="grid gap-1 pl-6 text-xs text-muted-foreground">
              {mappings.map(({ cue, reference }) => (
                <li className="wrap-anywhere" key={cue}>
                  {formatNarrationCue(cue, i18n)} ·{" "}
                  {reference && versionName(set, reference.id)}
                </li>
              ))}
              <li>
                <Trans>其他语气使用默认版本。</Trans>
              </li>
            </ul>
          ) : null}
        </>
      )}
      {activeMappings.length > 0 && (
        <p className="text-xs text-muted-foreground">
          <Trans>当前已启用情绪映射。</Trans>{" "}
          {model &&
            (!emotions || current?.versions?.revision !== set.revision) &&
            (emotions ? (
              <Trans>确认后使用上面的映射。</Trans>
            ) : (
              <Trans>本次确认后将关闭情绪映射。</Trans>
            ))}
        </p>
      )}
      {model && boundId && boundId !== set.default_version && (
        <p className="text-xs text-muted-foreground">
          <Trans>确认后改用默认版本，已有录音保持不变。</Trans>
        </p>
      )}
    </div>
  );
}

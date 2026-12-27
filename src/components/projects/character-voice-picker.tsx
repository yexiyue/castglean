import { Trans, useLingui } from "@lingui/react/macro";
import { type JSX, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  defaultReference,
  matchesReferenceBinding,
  ReferenceBindingOptions,
  referenceBindingEdit,
} from "@/components/voices/reference-binding-options";
import { StudioJobs } from "@/components/voices/studio-jobs";
import { useVoicePlayer } from "@/components/voices/voice-player";
import { useCloneRecommendation } from "@/hooks/use-clone-recommendation";
import { useRoleReferences } from "@/hooks/use-role-references";
import { useOrderedVoiceModels } from "@/hooks/use-speech-model-order";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type {
  ChapterAudioDeviceChoice,
  CloneRoute,
  LibraryVoice,
  ManualBindingEdit,
  ModelEntry,
  ReferenceSet,
  VoiceRef,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { modelId } from "@/lib/models";
import { bindingEdit, cloneModelOptions } from "@/lib/voice-assignment";
import { playVoiceRef, sameVoice } from "@/lib/voice-audition";
import { CloneModelSelect } from "./clone-model-select";
import {
  choiceId,
  type VoiceChoice,
  VoiceCombobox,
  type VoiceGroup,
} from "./voice-combobox";

interface CharacterVoicePickerProps {
  libraryVoices: LibraryVoice[];
  libraryLoading?: boolean;
  models: ModelEntry[];
  busy: boolean;
  studio: VoiceStudio;
  current: VoiceRef | null;
  targetLabel: string;
  workspaceId: string;
  targetKey: string;
  modelsLoading: boolean;
  modelsError: boolean;
  onModelsRetry: () => void;
  route?: CloneRoute | null;
  device?: ChapterAudioDeviceChoice | null;
  invalid?: boolean;
  suggested?: boolean;
  onDraftChange?: (dirty: boolean) => void;
  secondaryAction?: ReactNode;
  onAudition?: (voice: VoiceRef, clone?: ModelEntry, version?: string) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onPick: (edit: ManualBindingEdit) => void;
}

export function CharacterVoicePicker({
  libraryVoices,
  libraryLoading = false,
  models,
  busy,
  studio,
  current,
  targetLabel,
  workspaceId,
  targetKey,
  modelsLoading,
  modelsError,
  onModelsRetry,
  route,
  device,
  invalid,
  suggested,
  onDraftChange,
  secondaryAction,
  onAudition,
  open,
  defaultOpen,
  onOpenChange,
  onPick,
}: CharacterVoicePickerProps): JSX.Element {
  const { t } = useLingui();
  const player = useVoicePlayer();
  // Only the character directory keeps a per-target audition draft across navigation.
  const [session, setSession] = useWorkspaceState<{
    voice: VoiceRef | null;
    model: string | null;
  }>(workspaceId, JSON.stringify(["voicePicker", targetKey, current, route]), {
    voice: null,
    model: null,
  });
  const [local, setLocal] = useState<typeof session>({
    voice: null,
    model: null,
  });
  const [{ voice: chosen, model }, setDraft] = onAudition
    ? ([local, setLocal] as const)
    : ([session, setSession] as const);
  const ordered = useOrderedVoiceModels(models);
  const presets = ordered.filter(
    (entry) => entry.voice_catalog.length > 0 && entry.resource === "Ready",
  );
  const library: VoiceChoice[] = libraryVoices.map((voice) => ({
    key: JSON.stringify(["library", voice.id]),
    voice: { kind: "library", id: voice.id },
    name: voice.name,
    source: voice.origin?.kind === "official" ? t`官方音色` : t`我的音色`,
    description: voice.description ?? undefined,
    asset: voice,
    playable: true,
  }));
  const groups: VoiceGroup[] = presets.map((entry) => ({
    id: `${entry.backend}/${entry.model}`,
    name: entry.name,
    backend: entry.backend,
    items: entry.voice_catalog.map(
      (preset): VoiceChoice => ({
        key: JSON.stringify(["preset", entry.backend, entry.model, preset.id]),
        voice: {
          kind: "preset",
          backend: entry.backend,
          model: entry.model,
          voice: preset.id,
        },
        name: preset.name,
        description: preset.description ?? undefined,
        source: entry.name,
        playable: entry.available_devices.length > 0,
      }),
    ),
  }));
  for (const name of [t`官方音色`, t`我的音色`]) {
    const items = library.filter((item) => item.source === name);
    if (items.length) groups.unshift({ id: name, name, items });
  }
  const all = groups.flatMap((group) => group.items);
  const selection = chosen ?? current;
  const selected = selection
    ? all.find((choice) => sameVoice(choice.voice, selection))
    : undefined;
  const same = !!selected && !!current && sameVoice(selected.voice, current);
  const saved = same && route ? modelId(route) : null;
  const original = selected?.asset;
  const currentRoute = same ? (route ?? undefined) : undefined;
  const { versions, loading, failed, retry } = useRoleReferences(
    (original?.origin.kind === "imported" && original.transcript.trim()) ||
      currentRoute?.versions
      ? original?.id
      : undefined,
    JSON.stringify([workspaceId, targetKey, currentRoute]),
    !!currentRoute?.versions,
  );
  const proposed = versions && defaultReference(versions);
  const asset =
    original && proposed
      ? {
          ...original,
          duration: proposed.duration,
          transcript: proposed.transcript,
        }
      : original;
  const [mapping, setMapping] = useState<{
    set: ReferenceSet;
    model: string;
    enabled: boolean;
  }>();
  const selectedModel = model ?? saved;
  const { recommended } = useCloneRecommendation(
    selectedModel ? null : asset?.duration,
  );
  const options = cloneModelOptions(
    ordered,
    asset,
    device,
    selectedModel,
    recommended,
  );
  const { active } = options;
  const canApply =
    options.canApply &&
    !loading &&
    !failed &&
    (!versions || !!proposed?.available);
  const mapped = !!(
    versions &&
    currentRoute &&
    active === saved &&
    currentRoute.versions?.mappings.length &&
    matchesReferenceBinding(currentRoute, versions, true)
  );
  const emotions =
    mapping && mapping.set === versions && mapping.model === active
      ? mapping.enabled
      : mapped;
  const unchanged =
    !versions ||
    !!(
      currentRoute && matchesReferenceBinding(currentRoute, versions, emotions)
    );
  const clone = options.current?.entry;
  const readingSelection =
    !selected &&
    current &&
    (current.kind === "library" ? libraryLoading : modelsLoading);
  const alreadyBound =
    same &&
    !(suggested && chosen) &&
    !invalid &&
    unchanged &&
    (!asset || (!!saved && active === saved));
  function reset() {
    setMapping(undefined);
    setDraft({ voice: null, model: null });
    onDraftChange?.(false);
  }
  function auditionScope(choice: VoiceChoice): string {
    return JSON.stringify([
      "character-catalog",
      workspaceId,
      targetKey,
      choice.key,
      choice.asset ? active : null,
      versions?.default_version,
    ]);
  }
  function playReference({ id, name, transcript }: LibraryVoice) {
    void studio.run(() => player.playReference(id, name, transcript));
  }

  function audition(choice: VoiceChoice) {
    const version = versions?.default_version;
    if (onAudition) return onAudition(choice.voice, clone, version);
    playVoiceRef({
      voice: choice.voice,
      studio,
      player,
      models,
      clone,
      version,
      scope: auditionScope(choice),
    });
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      <VoiceCombobox
        groups={groups}
        selected={selected}
        triggerLabel={
          readingSelection
            ? t`正在读取音色…`
            : !onAudition && same && !invalid
              ? t`更换音色`
              : undefined
        }
        current={current}
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={onOpenChange}
        disabled={
          busy || (groups.length === 0 && (modelsLoading || modelsError))
        }
        secondaryAction={secondaryAction}
        onChoice={(voice) => {
          setMapping(undefined);
          setDraft({ voice, model: null });
          onDraftChange?.(
            !!suggested || !current || !sameVoice(current, voice),
          );
        }}
      />
      {modelsLoading && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在校验模型资源…</Trans>
        </p>
      )}
      {modelsError && (
        <div role="alert" className="text-xs text-destructive">
          <Trans>模型目录读取失败。</Trans>{" "}
          <Button size="xs" variant="ghost" onClick={onModelsRetry}>
            <Trans>重试读取模型</Trans>
          </Button>
        </div>
      )}
      {selected && (onAudition || asset || !alreadyBound) && (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {selected.source}
            {all.some(
              (choice) =>
                choice.key !== selected.key &&
                choice.name === selected.name &&
                choice.source === selected.source,
            )
              ? ` · ${choiceId(selected)}`
              : null}
          </p>
          {loading && (
            <p role="status" className="text-xs text-muted-foreground">
              <Trans>正在读取参考版本…</Trans>
            </p>
          )}
          {failed && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span role="alert">
                <Trans>无法读取参考版本，未更改绑定。</Trans>
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={retry}
              >
                <Trans>重新读取</Trans>
              </Button>
            </div>
          )}
          {asset && !loading && !failed && !modelsLoading && !modelsError && (
            <CloneModelSelect
              asset={asset}
              options={options}
              busy={busy}
              saved={saved}
              onReady={onModelsRetry}
              onChange={(value) => {
                setMapping(undefined);
                setDraft({ voice: chosen, model: value });
                onDraftChange?.(!same || value !== saved);
              }}
            />
          )}
          {versions && asset && (
            <ReferenceBindingOptions
              voiceId={asset.id}
              set={versions}
              model={clone}
              current={currentRoute}
              disabled={busy || !canApply}
              emotions={emotions}
              onEmotionsChange={(enabled) => {
                if (!active) return;
                setMapping({ set: versions, model: active, enabled });
                onDraftChange?.(
                  !same ||
                    active !== saved ||
                    enabled !== mapped ||
                    !currentRoute ||
                    !matchesReferenceBinding(currentRoute, versions, enabled),
                );
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {asset && !versions && !failed && !loading && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => playReference(asset)}
              >
                <Trans>听参考录音</Trans>
              </Button>
            )}

            <Button
              size="sm"
              variant="outline"
              aria-label={
                asset
                  ? undefined
                  : t`试听音色「${selected.name}」，来源：${selected.source}，ID：${choiceId(selected)}`
              }
              disabled={busy || !selected.playable || !canApply}
              onClick={() => audition(selected)}
            >
              {onAudition || asset ? (
                <Trans>生成试听</Trans>
              ) : (
                <Trans>试听</Trans>
              )}
            </Button>
            {!alreadyBound && (
              <>
                <Button
                  size="sm"
                  disabled={busy || !canApply}
                  aria-label={
                    versions
                      ? undefined
                      : t`将「${selected.name}」绑定给「${targetLabel}」，来源：${selected.source}，ID：${choiceId(selected)}`
                  }
                  onClick={() =>
                    onPick(
                      versions && asset && clone
                        ? referenceBindingEdit(
                            asset.id,
                            clone,
                            versions,
                            emotions,
                          )
                        : bindingEdit(selected.voice, clone),
                    )
                  }
                >
                  {versions ? (
                    <Trans>确认模型与版本</Trans>
                  ) : invalid && same ? (
                    <Trans>重新确认</Trans>
                  ) : onDraftChange ? (
                    <Trans>应用到本书</Trans>
                  ) : (
                    <Trans>绑定</Trans>
                  )}
                </Button>
                {(chosen || model || mapping) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={reset}
                  >
                    <Trans>取消</Trans>
                  </Button>
                )}
              </>
            )}
          </div>
          {!selected.playable && (
            <p className="w-full text-xs text-muted-foreground">
              <Trans>此模型没有可用的试听设备。</Trans>
            </p>
          )}
        </div>
      )}
      {!onAudition && selected && (
        <StudioJobs
          studio={studio}
          scope={auditionScope(selected)}
          models={models}
        />
      )}
    </div>
  );
}

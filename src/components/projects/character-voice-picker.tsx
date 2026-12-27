import { CloneModelSelect, useCloneModelOptions } from "./clone-model-select";
import { useWorkspaceState } from "@/lib/desktop-session";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState, type JSX, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  VoiceCombobox,
  choiceId,
  type VoiceChoice,
  type VoiceGroup,
} from "./voice-combobox";
import { modelId } from "@/lib/models";
import type { ChapterAudioDeviceChoice, CloneRoute } from "@/lib/bindings";
import { StudioJobs } from "@/components/voices/studio-jobs";
import { useVoicePlayer } from "@/components/voices/voice-player";
import { useOrderedVoiceModels } from "@/hooks/use-speech-model-order";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { LibraryVoice, ModelEntry, VoiceRef } from "@/lib/bindings";

import { playVoiceRef, sameVoice } from "@/lib/voice-audition";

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
  onAudition?: (voice: VoiceRef, clone?: ModelEntry) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onPick: (voice: VoiceRef, clone?: ModelEntry) => void;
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
    transcript: voice.transcript,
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
  const librarySelected = selected?.voice.kind === "library";
  const saved = same && route ? modelId(route) : null;
  const asset = selected?.asset;
  const options = useCloneModelOptions(ordered, asset, device, saved, model);
  const { clone, canApply, active } = options;
  const readingSelection =
    !selected &&
    current &&
    (current.kind === "library" ? libraryLoading : modelsLoading);
  const alreadyBound =
    same &&
    !(suggested && chosen) &&
    !invalid &&
    (!librarySelected || (!!saved && active === saved));
  function reset() {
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
    ]);
  }
  function preview(choice: VoiceChoice) {
    if (choice.voice.kind === "library") {
      const id = choice.voice.id;
      void studio.run(() =>
        player.playReference(id, choice.name, choice.transcript),
      );
    } else if (onAudition) {
      onAudition(choice.voice);
    } else {
      playVoiceRef({
        voice: choice.voice,
        studio,
        player,
        models,
        scope: auditionScope(choice),
      });
    }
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
      {selected && (onAudition || librarySelected || !alreadyBound) && (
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
          {asset && !modelsLoading && !modelsError && (
            <CloneModelSelect
              asset={asset}
              options={options}
              busy={busy}
              device={device}
              onReady={onModelsRetry}
              onChange={(value) => {
                setDraft({ voice: chosen, model: value });
                onDraftChange?.(!same || value !== saved);
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {librarySelected && (onAudition || !same) && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => preview(selected)}
              >
                <Trans>听参考录音</Trans>
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              aria-label={
                librarySelected
                  ? undefined
                  : t`试听音色「${selected.name}」，来源：${selected.source}，ID：${choiceId(selected)}`
              }
              disabled={busy || !selected.playable || !canApply}
              onClick={() => {
                if (!clone) return preview(selected);
                if (onAudition) return onAudition(selected.voice, clone);
                playVoiceRef({
                  voice: selected.voice,
                  studio,
                  player,
                  models,
                  clone,
                  scope: auditionScope(selected),
                });
              }}
            >
              {onAudition || librarySelected ? (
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
                  aria-label={t`将「${selected.name}」绑定给「${targetLabel}」，来源：${selected.source}，ID：${choiceId(selected)}`}
                  onClick={() => onPick(selected.voice, clone)}
                >
                  {invalid && same ? (
                    <Trans>重新确认</Trans>
                  ) : onDraftChange ? (
                    <Trans>应用到本书</Trans>
                  ) : (
                    <Trans>绑定</Trans>
                  )}
                </Button>
                {(chosen || model) && (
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

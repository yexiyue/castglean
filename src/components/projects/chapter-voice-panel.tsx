import { Trans, useLingui } from "@lingui/react/macro";
import { type JSX, type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { LibraryVoiceName } from "@/components/voices/library-voice-name";
import { useChapterVoiceBindings } from "@/hooks/use-chapter-voice-bindings";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceLibrary } from "@/hooks/use-voice-library";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type {
  BindingTarget,
  ByteRange,
  Chapter,
  Character,
  FrozenVersions,
  ManualBindingEdit,
  Segment,
  VoiceRef,
} from "@/lib/bindings";
import { bindingEdit } from "@/lib/voice-assignment";
import {
  characterDisplayLabel,
  presetPlayable,
  sameTarget,
} from "@/lib/voice-audition";
import {
  ChapterVoiceAuditions,
  useChapterVoiceAudition,
} from "./chapter-voice-auditions";
import { CharacterVoicePicker } from "./character-voice-picker";

interface ChapterVoicePanelProps {
  projectId: string;
  chapter: Chapter;
  characters: Character[];
  segment: Segment | null;
  sourceRange?: ByteRange | null;
  requestedTarget: BindingTarget | null;
  attributionPending: boolean;
  renderStyle?: (
    voice: VoiceRef | null,
    versions?: FrozenVersions | null,
  ) => ReactNode;
}

/** Chapter-local casting. Always query the host revision immediately before writing. */
export function ChapterVoicePanel({
  projectId,
  chapter,
  characters,
  segment,
  sourceRange,
  requestedTarget,
  attributionPending,
  renderStyle,
}: ChapterVoicePanelProps): JSX.Element {
  const { t } = useLingui();
  const resources = useModelResources();
  const studio = useVoiceStudio();
  const library = useVoiceLibrary(projectId);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [openPickerKey, setOpenPickerKey] = useState<string | null>(null);
  const { bindings, operations, reading, failed, refresh } =
    useChapterVoiceBindings(projectId);
  const busy =
    !!operations.operation ||
    !!operations.profileOperation ||
    !!operations.identityOperation;
  const completion = operations.completion;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Close the picker after a committed binding edit.
  useEffect(() => {
    setEditingKey(null);
    setOpenPickerKey(null);
  }, [completion]);
  let target = requestedTarget;
  if (!target && segment?.attribution.state === "narrator") {
    target = { kind: "narrator" };
  } else if (!target && segment?.attribution.state === "resolved") {
    target = {
      kind: "character",
      character_id: segment.attribution.character_id,
    };
  }
  const requestedKey = requestedTarget
    ? requestedTarget.kind === "character"
      ? requestedTarget.character_id
      : "narrator"
    : null;
  useEffect(() => {
    if (!requestedKey) return;
    setEditingKey(requestedKey);
    const frame = requestAnimationFrame(() => setOpenPickerKey(requestedKey));
    return () => cancelAnimationFrame(frame);
  }, [requestedKey]);

  const bindingsKnown = !reading && !failed;
  const binding =
    target && bindingsKnown
      ? bindings.find((entry) => sameTarget(entry.target, target))
      : undefined;
  const key = target?.kind === "character" ? target.character_id : "narrator";
  const pickerOpen = openPickerKey === key;
  const targetLabel =
    target?.kind === "character"
      ? characterDisplayLabel(characters, target.character_id, t`未知角色`)
      : t`旁白`;
  const voice = binding?.voice;
  const model =
    voice?.kind === "preset"
      ? resources.entries.find(
          (entry) =>
            entry.backend === voice.backend && entry.model === voice.model,
        )
      : resources.entries.find(
          (entry) =>
            entry.backend === binding?.cloneRoute?.backend &&
            entry.model === binding?.cloneRoute?.model,
        );
  const voiceName =
    voice?.kind === "preset"
      ? (model?.voice_catalog.find((item) => item.id === voice.voice)?.name ??
        voice.voice)
      : voice && <LibraryVoiceName id={voice.id} />;
  const readyTarget = bindingsKnown && !attributionPending ? target : null;
  const canBind = readyTarget !== null;
  const needsVoice = !voice || binding?.validity !== "valid";
  const resolvedVoice = readyTarget && !needsVoice ? (voice ?? null) : null;
  const showPicker =
    canBind && (needsVoice || editingKey === key || pickerOpen);
  const showVoiceActions = readyTarget && !needsVoice && !showPicker;
  const audition = useChapterVoiceAudition({
    projectId,
    chapter,
    key,
    sourceRange: sourceRange ?? segment?.range,
    studio,
    models: resources.entries,
  });
  const bind = (edit: ManualBindingEdit) => {
    if (canBind) void operations.start(readyTarget, edit);
  };
  const panel = (
    <section
      className="flex min-w-0 flex-col gap-3"
      aria-label={t`本章声音设置`}
    >
      {!requestedTarget && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">
            <Trans comment="章节右侧的角色声音属性">声音</Trans>
          </h3>
          {target && !attributionPending && (
            <span className="text-xs wrap-anywhere text-muted-foreground">
              {targetLabel}
            </span>
          )}
        </div>
      )}
      {!target && !attributionPending && (
        <p className="text-sm text-muted-foreground">
          <Trans>确定说话人后可设置声音。</Trans>
        </p>
      )}
      {readyTarget && (!requestedTarget || voice) && (
        <p
          className="text-sm wrap-anywhere text-muted-foreground"
          role="status"
        >
          {voiceName ?? t`未绑定`}
          {model && ` · ${model.name}`}
        </p>
      )}
      {readyTarget && voice && needsVoice && (
        <p className="text-xs text-muted-foreground">
          <Trans>当前绑定的音色不可用。</Trans>
        </p>
      )}
      {showVoiceActions && (
        <div className="flex flex-wrap items-center gap-2">
          {voice && (voice.kind === "preset" || model) && (
            <Button
              size="sm"
              variant="outline"
              disabled={
                busy ||
                audition.reading ||
                studio.pending ||
                resources.loading ||
                !!resources.error ||
                (voice.kind === "library"
                  ? model?.resource !== "Ready"
                  : !presetPlayable(resources.entries, voice))
              }
              onClick={() =>
                void audition.generate(
                  voice,
                  voice.kind === "library" ? model : undefined,
                  binding?.cloneRoute?.versions?.default_version,
                )
              }
            >
              <Trans comment="合成一段用于试听的声音">生成试听</Trans>
            </Button>
          )}
          {canBind && (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              disabled={busy}
              onClick={() => {
                setEditingKey(key);
                setOpenPickerKey(key);
              }}
            >
              <Trans>更换音色</Trans>
            </Button>
          )}
        </div>
      )}
      {showPicker && (
        <CharacterVoicePicker
          key={audition.scope}
          libraryVoices={library.voices}
          route={binding?.cloneRoute}
          invalid={!!voice && needsVoice}
          models={resources.error || resources.loading ? [] : resources.entries}
          busy={
            busy ||
            audition.reading ||
            studio.pending ||
            library.loading ||
            resources.loading ||
            !!resources.error
          }
          studio={studio}
          current={voice ?? null}
          targetLabel={targetLabel}
          workspaceId={projectId}
          targetKey={audition.scope}
          modelsLoading={resources.loading}
          modelsError={!!resources.error}
          onModelsRetry={() => void resources.refresh()}
          onPick={bind}
          onAudition={audition.generate}
          open={pickerOpen}
          onOpenChange={(open) => setOpenPickerKey(open ? key : null)}
        />
      )}
      <ChapterVoiceAuditions
        libraryVoices={library.voices}
        studio={studio}
        models={resources.entries}
        audition={audition}
        visible={!!target && !attributionPending}
        busy={busy}
        voice={voice}
        bind={canBind ? (choice) => bind(bindingEdit(choice)) : undefined}
      />
      {operations.operation?.busy && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在保存…</Trans>
        </p>
      )}
      {reading && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在读取声音设置…</Trans>
        </p>
      )}
      {failed && (
        <Button
          variant="outline"
          size="sm"
          disabled={reading}
          onClick={() => void refresh()}
        >
          <Trans>重新读取声音设置</Trans>
        </Button>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>未能确认声音设置，请重新读取后核对。</Trans>
        </p>
      )}
    </section>
  );
  return (
    <>
      {renderStyle?.(resolvedVoice, binding?.cloneRoute?.versions)}
      {renderStyle && <Separator />}
      {panel}
    </>
  );
}

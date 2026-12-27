import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { AudioLinesIcon, BarChartIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  defaultReference,
  ReferenceBindingOptions,
  referenceBindingEdit,
} from "@/components/voices/reference-binding-options";
import { StudioJobs } from "@/components/voices/studio-jobs";
import { useVoicePlayer } from "@/components/voices/voice-player";
import { useBindingOperations } from "@/hooks/use-binding-operations";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  type BindingStateView_Serialize,
  type BindingTarget,
  type Chapter_Serialize,
  commands,
  type LibraryVoice,
  type ModelEntry,
  type ReferenceSet,
  type TargetUsageView,
  type VoiceRef,
} from "@/lib/bindings";
import type { CloneOrigin } from "@/lib/clone-application";
import { useWorkspaceState } from "@/lib/desktop-session";
import { modelId } from "@/lib/models";
import { referenceLimit, supportsReference } from "@/lib/reference-duration";
import { cn } from "@/lib/utils";
import {
  AUDITION_TEXT,
  playVoiceRef,
  presetPlayable,
} from "@/lib/voice-audition";
import { CharacterDetailSection as Section } from "./character-detail-section";
import { CharacterVoicePicker } from "./character-voice-picker";

function useRoleReferences(
  id: string | undefined,
  bindingKey: string,
  frozen: boolean,
) {
  const [attempt, setAttempt] = useState(0);
  const scope = JSON.stringify([bindingKey, attempt]);
  const [result, setResult] = useState<{
    scope: string;
    set: ReferenceSet | null;
  }>();
  useEffect(() => {
    if (!id) {
      setResult(undefined);
      return;
    }
    let active = true;
    void commands.referenceSet(id).then(
      (set) => {
        if (active) setResult({ scope, set });
      },
      () => {
        if (active) setResult({ scope, set: null });
      },
    );
    return () => {
      active = false;
    };
  }, [id, scope]);
  const set = id && result?.scope === scope ? result.set : undefined;
  return {
    loading: !!id && set === undefined,
    // A missing manifest must not turn an existing versioned binding into
    // a one-click legacy model change.
    failed: set === null || (frozen && set?.revision === 0),
    versions: set?.revision ? set : undefined,
    retry() {
      setAttempt((value) => value + 1);
    },
  };
}

export function CharacterVoiceAssignment({
  projectRevision,
  projectId,
  target,
  title,
  binding,
  chapters,
  studio,
  models,
  voiceName,
  libraryVoices,
  modelsLoading,
  modelsError,
  onModelsRetry,
  busy,
  onError,
  onBindVoice,
  onDesign,
  designFormSlot,
  designSlot,
  genderSlot,
}: {
  projectId: string;
  projectRevision: number;
  target: BindingTarget;
  title: string;
  binding: BindingStateView_Serialize | null;
  chapters: Chapter_Serialize[];
  studio: VoiceStudio;
  models: ModelEntry[];
  voiceName: (voice: VoiceRef) => string;
  libraryVoices: LibraryVoice[];
  modelsLoading: boolean;
  modelsError: boolean;
  onModelsRetry: () => void;
  busy: boolean;
  onError: () => void;
  onBindVoice: (
    target: BindingTarget,
    voice: VoiceRef | null,
    clone?: ModelEntry,
  ) => void;
  onDesign: (target: BindingTarget) => void;
  designFormSlot?: ReactNode;
  designSlot: ReactNode;
  /** The casting gender setting; it narrows what this section offers. */
  genderSlot?: ReactNode;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [, setOrigin] = useWorkspaceState<CloneOrigin | null>(
    "voices",
    "clone-origin",
    null,
  );
  const [usage, setUsage] = useState<TargetUsageView | null>(null);
  const voice = binding?.voice ?? null;
  const origin = binding?.origin;
  const cloneModels = models.filter(
    (entry) =>
      entry.capabilities.reference_cloning &&
      entry.resource === "Ready" &&
      entry.available_devices.some(
        (device) => device === "Cpu" || device === "Metal",
      ),
  );
  const route = binding?.cloneRoute;
  const operations = useBindingOperations(projectId);
  const invalid = voice && binding?.validity && binding.validity !== "valid";
  const library = voice?.kind === "library" && !invalid ? voice : undefined;
  const asset = library && libraryVoices.find((row) => row.id === library.id);
  const { versions, loading, failed, retry } = useRoleReferences(
    !asset ||
      (asset.origin.kind === "imported" && asset.transcript.trim()) ||
      route?.versions
      ? library?.id
      : undefined,
    JSON.stringify([
      projectId,
      target,
      library?.id,
      binding?.revision,
      operations.completion,
    ]),
    !!route?.versions,
  );
  // Keep proposed settings local until confirmation. Never transfer consent
  // to another target, model or freshly read manifest.
  const [draft, setDraft] = useState<{
    set: ReferenceSet;
    model: string;
    emotions: boolean;
  }>();
  const pending = versions && draft?.set === versions ? draft : undefined;
  const selectedModel = pending?.model ?? (route && modelId(route));
  const currentClone = cloneModels.findIndex(
    (entry) => modelId(entry) === selectedModel,
  );
  const selected = cloneModels[currentClone];
  const proposed = versions && defaultReference(versions);
  const limit = selected && referenceLimit(selected);
  const incompatible =
    selected && proposed && !supportsReference(selected, proposed.duration);
  const legacy = !loading && !failed && !versions;
  const automatic = origin?.origin === "automatic" ? origin : null;
  const player = useVoicePlayer();
  const canAuditionBound = !!voice && !invalid && presetPlayable(models, voice);
  const targetKey =
    target.kind === "narrator" ? "narrator" : target.character_id;
  const boundAuditionScope = JSON.stringify([
    "character-bound",
    projectId,
    targetKey,
    voice,
    route,
  ]);
  const designScope = JSON.stringify(["character-design", projectId, target]);
  const catalogBlock = (
    <CharacterVoicePicker
      key={targetKey}
      libraryVoices={libraryVoices}
      models={models}
      busy={busy || modelsLoading}
      studio={studio}
      current={invalid ? null : voice}
      targetLabel={title}
      workspaceId={projectId}
      targetKey={targetKey}
      modelsLoading={modelsLoading}
      modelsError={modelsError}
      onModelsRetry={onModelsRetry}
      secondaryAction={
        <>
          {projectId !== "sample" && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setOrigin({ projectId, projectRevision, target, label: title });
                void navigate({
                  to: "/voices/new",
                  search: { entry: "project" },
                });
              }}
            >
              <Trans>克隆音色</Trans>
            </Button>
          )}
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => onDesign(target)}
          >
            <Trans>设计新音色</Trans>
          </Button>
        </>
      }
      onPick={(picked) => onBindVoice(target, picked)}
    />
  );

  return (
    <Section>
      {voice && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <AudioLinesIcon className="size-4 shrink-0 text-muted-foreground" />
              <span
                className={cn(
                  "truncate text-sm font-medium",
                  invalid && "text-destructive",
                )}
              >
                {invalid ? <Trans>绑定音色已失效</Trans> : voiceName(voice)}
              </span>
              {origin?.origin === "suggestion" ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  <Trans>来自建议</Trans>
                </span>
              ) : null}
            </div>
            {automatic && (
              <p className="text-xs text-muted-foreground">
                {automaticBasisNote(target, automatic)}
              </p>
            )}
            {!invalid && origin?.origin === "manual" && (
              <p className="text-xs text-muted-foreground">
                <Trans>人工绑定 · 不会自动更换</Trans>
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t`使用统计`}
                    title={t`使用统计`}
                    disabled={busy}
                    onClick={() =>
                      void commands
                        .voiceBindingUsage(projectId, target)
                        .then(setUsage)
                        .catch(onError)
                    }
                  />
                }
              >
                <BarChartIcon className="size-4" />
              </PopoverTrigger>
              <PopoverContent align="end" className="max-h-64 overflow-y-auto">
                {usage ? (
                  <div className="text-xs">
                    <p className="pb-1 text-muted-foreground">
                      <Trans>共 {usage.totalSegments} 处</Trans>
                    </p>
                    {usage.chapters.map((chapter) => (
                      <p key={chapter.chapterId}>
                        {chapters.find((c) => c.id === chapter.chapterId)
                          ?.title ?? chapter.chapterId}{" "}
                        · {chapter.segmentIds.length}
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <Trans>读取中…</Trans>
                  </p>
                )}
              </PopoverContent>
            </Popover>
            {(voice.kind !== "library" || legacy) && (
              <Button
                size="sm"
                variant={canAuditionBound ? "default" : "outline"}
                disabled={busy || !canAuditionBound}
                onClick={() =>
                  playVoiceRef({
                    voice,
                    studio,
                    player,
                    models,
                    scope: boundAuditionScope,
                  })
                }
              >
                {voice.kind === "library" ? (
                  <Trans>听参考录音</Trans>
                ) : (
                  <Trans>试听</Trans>
                )}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onBindVoice(target, null)}
            >
              <Trans comment="Remove this narration or character voice assignment.">
                解绑
              </Trans>
            </Button>
          </div>
        </div>
      )}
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
          <Button variant="outline" size="sm" disabled={busy} onClick={retry}>
            <Trans>重新读取</Trans>
          </Button>
        </div>
      )}
      {library && !loading && !failed && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Trans>朗读模型</Trans>
          <NativeSelect
            aria-label={t`朗读模型`}
            className="max-w-full min-w-0 flex-1 text-foreground"
            size="sm"
            disabled={
              busy || modelsLoading || modelsError || !cloneModels.length
            }
            value={currentClone}
            onChange={(event) => {
              const choice = cloneModels[Number(event.target.value)];
              if (!choice) return;
              if (versions) {
                setDraft({
                  set: versions,
                  model: modelId(choice),
                  emotions: false,
                });
              } else {
                onBindVoice(target, library, choice);
              }
            }}
          >
            <option value={-1} disabled>
              {modelsLoading
                ? t`正在读取…`
                : modelsError
                  ? t`读取模型失败`
                  : route
                    ? t`已选模型不可用`
                    : cloneModels.length
                      ? t`选择朗读模型`
                      : t`请先准备支持声音克隆的模型`}
            </option>
            {cloneModels.map((entry, index) => (
              <option
                key={JSON.stringify([entry.backend, entry.model])}
                value={index}
              >
                {entry.name}
              </option>
            ))}
          </NativeSelect>
          {legacy && currentClone >= 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || modelsLoading || modelsError}
              onClick={() => {
                const model = cloneModels[currentClone];
                const device = model.available_devices.find(
                  (d) => d === "Metal" || d === "Cpu",
                );
                if (!device) return;
                void studio.start(
                  {
                    kind: "audition",
                    backend: model.backend,
                    model: model.model,
                    device,
                    voice: library,
                    text: AUDITION_TEXT,
                    style: null,
                  },
                  null,
                  boundAuditionScope,
                );
              }}
            >
              <Trans>试听朗读</Trans>
            </Button>
          )}
          {legacy && currentClone >= 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || modelsLoading || modelsError}
              onClick={() =>
                onBindVoice(target, library, cloneModels[currentClone])
              }
            >
              <Trans>重新确认</Trans>
            </Button>
          )}
        </div>
      )}
      {library && versions && (
        <>
          <ReferenceBindingOptions
            voiceId={library.id}
            set={versions}
            current={route}
            model={incompatible ? undefined : selected}
            disabled={busy}
            emotions={pending?.emotions ?? false}
            onEmotionsChange={(emotions) =>
              setDraft({
                set: versions,
                model: modelId(selected),
                emotions,
              })
            }
          />
          {incompatible && (
            <p role="alert" className="text-xs text-muted-foreground">
              <Trans>
                当前模型需要 1 至 {limit} 秒的参考录音，请更换模型或默认版本。
              </Trans>
            </p>
          )}
          {selected && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={
                  busy ||
                  modelsLoading ||
                  modelsError ||
                  incompatible ||
                  !proposed?.available
                }
                onClick={() =>
                  void operations.start(
                    target,
                    referenceBindingEdit(
                      library.id,
                      selected,
                      versions,
                      pending?.emotions ?? false,
                    ),
                    {
                      projectRevision,
                      bindingRevision: binding?.revision ?? 0,
                    },
                  )
                }
              >
                <Trans>确认模型与版本</Trans>
              </Button>
              {pending && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setDraft(undefined)}
                >
                  <Trans>取消更改</Trans>
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {(voice?.kind === "preset" || (legacy && currentClone >= 0)) && (
        <StudioJobs
          studio={studio}
          scope={boundAuditionScope}
          models={models}
        />
      )}
      {catalogBlock}
      {designFormSlot}
      <StudioJobs studio={studio} scope={designScope} />
      {designSlot}
      {genderSlot}
    </Section>
  );
}

type AutomaticOrigin = Extract<
  BindingStateView_Serialize["origin"],
  { origin: "automatic" }
>;

/** Why an automatic binding holds this voice, for a person deciding whether to override it. */
function automaticBasisNote(
  target: BindingTarget,
  origin: AutomaticOrigin,
): ReactNode {
  if (target.kind === "narrator") return <Trans>朗读时自动绑定</Trans>;
  if (origin.basis === "matched") {
    return <Trans comment="宿主根据角色画像自动匹配音色">按角色画像匹配</Trans>;
  }
  if (origin.basis === "narrator_fallback") {
    return origin.reason === "no_matching_voice" ? (
      <Trans>旁白代读 · 无符合要求的音色</Trans>
    ) : (
      <Trans>旁白代读 · 可用音色已用完</Trans>
    );
  }
  return (
    <Trans comment="角色暂用一个独立音色，之后开听时会重新评估">待定音色</Trans>
  );
}

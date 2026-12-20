import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { AudioLinesIcon, BarChartIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { StudioJobs } from "@/components/voices/studio-jobs";
import { useVoicePlayer } from "@/components/voices/voice-player";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  type BindingStateView_Serialize,
  type BindingTarget,
  type Chapter_Serialize,
  commands,
  type LibraryVoice,
  type ModelEntry,
  type TargetUsageView,
  type VoiceRef,
} from "@/lib/bindings";
import { cn } from "@/lib/utils";
import {
  AUDITION_TEXT,
  playVoiceRef,
  presetPlayable,
} from "@/lib/voice-audition";
import { CharacterDetailSection as Section } from "./character-detail-section";
import { CharacterVoicePicker } from "./character-voice-picker";

export function CharacterVoiceAssignment({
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
  const currentClone = cloneModels.findIndex(
    (entry) => entry.backend === route?.backend && entry.model === route?.model,
  );
  const automatic = origin?.origin === "automatic" ? origin : null;
  const invalid = voice && binding?.validity && binding.validity !== "valid";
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
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => onDesign(target)}
        >
          <Trans>设计新音色</Trans>
        </Button>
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
      {voice?.kind === "library" && !invalid && (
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
              if (choice) onBindVoice(target, voice, choice);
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
          {currentClone >= 0 && (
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
                    voice,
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
          {currentClone >= 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || modelsLoading || modelsError}
              onClick={() =>
                onBindVoice(target, voice, cloneModels[currentClone])
              }
            >
              <Trans>重新确认</Trans>
            </Button>
          )}
        </div>
      )}
      {(voice?.kind === "preset" || currentClone >= 0) && (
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
    return (
      <Trans comment="角色已自动分配到同性别标签的音色">按配音性别匹配</Trans>
    );
  }
  if (origin.basis === "narrator_fallback") {
    return origin.reason === "no_matching_voice" ? (
      <Trans>旁白代读 · 无可用的同性别音色</Trans>
    ) : (
      <Trans>旁白代读 · 可用音色已用完</Trans>
    );
  }
  return (
    <Trans comment="角色暂用一个独立音色，之后开听时会重新评估">待定音色</Trans>
  );
}

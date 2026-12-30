import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { AudioLinesIcon, BarChartIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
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
  type ManualBindingEdit,
  type ModelEntry,
  type TargetUsageView,
  type VoiceRef,
} from "@/lib/bindings";
import type { CloneOrigin } from "@/lib/clone-application";
import { useWorkspaceState } from "@/lib/desktop-session";
import { cn } from "@/lib/utils";
import { playVoiceRef, presetPlayable } from "@/lib/voice-audition";
import { CharacterDetailSection as Section } from "./character-detail-section";
import { CharacterVoicePicker } from "./character-voice-picker";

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
  onBindVoice: (target: BindingTarget, edit: ManualBindingEdit) => void;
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
  const route = binding?.cloneRoute;
  const invalid = voice && binding?.validity && binding.validity !== "valid";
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
      key={boundAuditionScope}
      route={route}
      invalid={!!invalid}
      libraryVoices={libraryVoices}
      models={models}
      busy={busy || modelsLoading}
      studio={studio}
      current={voice}
      targetLabel={title}
      workspaceId={projectId}
      targetKey={JSON.stringify([targetKey, binding?.revision])}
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
                  to: "/voices/clone",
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
      onPick={(edit) => onBindVoice(target, edit)}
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
            {voice.kind === "preset" && (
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
                <Trans>试听</Trans>
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onBindVoice(target, { type: "unbind" })}
            >
              <Trans comment="Remove this narration or character voice assignment.">
                解绑
              </Trans>
            </Button>
          </div>
        </div>
      )}
      {voice?.kind === "preset" && (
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

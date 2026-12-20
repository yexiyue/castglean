import { Trans, useLingui } from "@lingui/react/macro";
import { AudioWaveformIcon, CheckIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { AuditionText } from "@/components/voices/audition-text";
import { InlineVoicePreview } from "@/components/voices/inline-voice-preview";
import { StudioJobs } from "@/components/voices/studio-jobs";
import { TtsArtifactRating } from "@/components/voices/tts-rating";
import { useVoicePlayer } from "@/components/voices/voice-player";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  type AuditionPassage,
  type BindingAdoptionSource,
  commands,
  type ModelEntry,
  type Preview_Serialize,
  type SuggestedVoiceView,
  type VoiceRef,
} from "@/lib/bindings";
import {
  playVoiceRef,
  presetPlayable,
  sameVoice,
  voiceLabel,
} from "@/lib/voice-audition";

export function CastingVoiceOption({
  projectId,
  runId,
  scope,
  candidate,
  preview,
  sharedText,
  bound,
  view,
  disabled,
  models,
  studio,
  passage,
  onAdopt,
}: {
  projectId: string;
  runId: string;
  scope: string;
  candidate: SuggestedVoiceView;
  preview?: Preview_Serialize;
  sharedText?: string | null;
  bound: boolean;
  view: "center" | "details" | "summary";
  disabled: boolean;
  models?: ModelEntry[];
  studio: VoiceStudio;
  passage: AuditionPassage | null;
  onAdopt: (
    voice: VoiceRef,
    source: BindingAdoptionSource | null,
  ) => Promise<void>;
}) {
  const { t } = useLingui();
  const player = useVoicePlayer();
  const { voice, validity } = candidate;
  const inline = view !== "center";
  const match =
    preview?.voice && sameVoice(preview.voice, voice) ? preview : undefined;
  const audio = match?.status === "available" ? match : undefined;
  const hasJob =
    inline && studio.jobs.some((job) => studio.scopeForJob(job.id) === scope);
  const name = candidate.label || voiceLabel(voice);
  const invalid = validity !== "valid";
  const canSynthesize = models && presetPlayable(models, voice);
  const model =
    voice.kind === "preset" && inline
      ? models?.find(
          (item) =>
            item.backend === voice.backend && item.model === voice.model,
        )
      : undefined;
  const modelName =
    voice.kind === "preset" && inline
      ? model?.name || voice.backend
      : undefined;
  let loadAudio: (() => Promise<string>) | undefined;
  if (audio)
    loadAudio = () => commands.castingPreviewAudio(projectId, runId, audio.id);
  else if (voice.kind === "library")
    loadAudio = () => commands.voiceReferenceAudio(voice.id);
  const notReady =
    inline && !!models && !invalid && !canSynthesize && !loadAudio && !hasJob;
  const note = !hasJob && match && match.status !== "available" ? match : null;
  const playback = loadAudio ? (
    <InlineVoicePreview
      variant={inline ? "row" : "compact"}
      label={audio ? t`试听` : t`参考录音`}
      name={name}
      disabled={!audio && invalid}
      loadAudio={loadAudio}
    />
  ) : (
    !hasJob &&
    !notReady &&
    !invalid && (
      <Button
        size="sm"
        className="self-start"
        variant={inline ? "secondary" : "ghost"}
        disabled={
          disabled ||
          studio.pending ||
          passage?.kind === "unavailable" ||
          !canSynthesize
        }
        onClick={() =>
          models &&
          playVoiceRef({
            voice,
            text: passage?.kind === "available" ? passage.text : undefined,
            studio,
            player,
            models,
            scope,
          })
        }
      >
        <AudioWaveformIcon aria-hidden />
        {inline ? <Trans>生成试听</Trans> : <Trans>试听</Trans>}
      </Button>
    )
  );
  return (
    <li className="flex min-w-0 flex-col gap-1.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <span>{name}</span>
            {modelName && (
              <span className="text-xs text-muted-foreground">{modelName}</span>
            )}
          </div>
          {invalid && (
            <p className="text-xs text-warning-foreground">
              <Trans>原音色已移除或更换，请重新选声。</Trans>
            </p>
          )}
          {view !== "summary" && candidate.reason && (
            <p className="text-xs leading-5 text-muted-foreground">
              {candidate.reason}
            </p>
          )}
        </div>
        {!inline && playback}
        {inline && bound ? (
          <CurrentBinding />
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || invalid || bound}
            onClick={() =>
              void onAdopt(
                voice,
                audio ? { kind: "preview", previewId: audio.id } : null,
              )
            }
          >
            {bound && <Trans>当前绑定</Trans>}
            {!bound && (inline ? <Trans>采用</Trans> : <Trans>采用绑定</Trans>)}
          </Button>
        )}
      </div>
      {inline && (playback || notReady || note) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {playback}
          {notReady && (
            <p className="text-xs text-muted-foreground">
              <Trans>此模型尚未就绪</Trans>
            </p>
          )}
          {note && <PreviewStatusNote preview={note} />}
        </div>
      )}
      {audio?.text && audio.text !== sharedText && (
        <AuditionText text={audio.text} />
      )}
      {view !== "summary" && audio?.feedback && (
        <TtsArtifactRating
          key={audio.id}
          read={() => commands.ttsCastingRating(projectId, runId, audio.id)}
          write={(rating) =>
            commands.ttsRateCasting(projectId, runId, audio.id, rating)
          }
        />
      )}
      <StudioJobs
        studio={studio}
        scope={scope}
        models={models}
        inline={inline}
      />
    </li>
  );
}

export function CurrentBinding() {
  return (
    <span
      role="status"
      className="flex min-h-7 shrink-0 items-center gap-1 text-xs text-muted-foreground"
    >
      <CheckIcon aria-hidden className="size-3.5" />
      <Trans>当前绑定</Trans>
    </span>
  );
}

export function PreviewStatusNote({ preview }: { preview: Preview_Serialize }) {
  if (preview.status === "available") return null;
  return (
    <p role="status" className="text-xs text-muted-foreground">
      {preview.status === "unapproved" ? (
        <Trans>尚未批准此试听。</Trans>
      ) : (
        <Trans>试听音频当前不可用。</Trans>
      )}
    </p>
  );
}

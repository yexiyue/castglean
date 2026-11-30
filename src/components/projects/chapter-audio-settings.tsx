import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type {
  ChapterAudioDeviceChoice,
  ChapterAudioMode,
  PlaybackMode,
  ChapterAudioModel,
  VoiceRef,
} from "@/lib/bindings";
import { chapterAudioModelList } from "@/lib/chapter-audio";
import { supportsNarration } from "@/lib/narrator-choice";
import { CharacterVoicePicker } from "./character-voice-picker";

export function ChapterAudioSettings({
  projectId,
  playback,
  onPlayback,
  mode,
  device,
  showMetal,
  versionModels,
  narrator,
  busy,
  analysisReady,
  narratorOnly = false,
  analysisBusy,
  needsAnalysisModel,
  onMode,
  onDevice,
  onNarrator,
  onListen,
  onRegenerate,
}: {
  projectId: string;
  playback: PlaybackMode;
  onPlayback: (mode: PlaybackMode) => void;
  mode: ChapterAudioMode;
  device: ChapterAudioDeviceChoice | null;
  showMetal: boolean;
  versionModels: ChapterAudioModel[];
  narrator: VoiceRef | null;
  busy: boolean;
  analysisReady: boolean;
  narratorOnly?: boolean;
  analysisBusy: boolean;
  needsAnalysisModel: boolean;
  onMode: (mode: ChapterAudioMode) => void;
  onDevice: (device: ChapterAudioDeviceChoice | null) => void;
  onNarrator: (voice: VoiceRef) => void;
  onListen: () => void;
  onRegenerate?: () => void;
}) {
  const { t } = useLingui();
  const radioId = useId();
  const models = useModelResources();
  const studio = useVoiceStudio();
  return (
    <div
      className={
        narratorOnly
          ? "min-h-0"
          : "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
      }
    >
      {!narratorOnly && (
        <>
          <RadioGroup
            aria-label={t`制作方式`}
            className="grid-cols-2"
            value={mode}
            onValueChange={(value) => {
              if (value === "narrator" || value === "multi_role") onMode(value);
            }}
          >
            <label
              htmlFor={`${radioId}-narrator`}
              className="flex min-w-0 items-center gap-2 rounded-md border p-2 text-sm"
            >
              <RadioGroupItem
                id={`${radioId}-narrator`}
                value="narrator"
                aria-label={t`单音色旁白`}
              />
              <Trans>单音色旁白</Trans>
            </label>
            <label
              htmlFor={`${radioId}-multi-role`}
              className="flex min-w-0 items-center gap-2 rounded-md border p-2 text-sm"
            >
              <RadioGroupItem
                id={`${radioId}-multi-role`}
                value="multi_role"
                aria-label={t`多角色`}
              />
              <Trans>多角色</Trans>
            </label>
          </RadioGroup>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">
              <Trans>播放方式</Trans>
            </legend>
            <RadioGroup
              aria-label={t`播放方式`}
              value={playback}
              className="flex flex-wrap gap-4"
              onValueChange={(value) => {
                if (value === "continuous" || value === "chapter")
                  onPlayback(value);
              }}
            >
              {[
                { value: "continuous", label: t`连续播放` },
                { value: "chapter", label: t`播完本章停止` },
              ].map((option) => (
                <label
                  key={option.value}
                  className="flex items-center gap-2 text-sm"
                  htmlFor={`${radioId}-${option.value}`}
                >
                  <RadioGroupItem
                    id={`${radioId}-${option.value}`}
                    value={option.value}
                    aria-label={option.label}
                  />
                  {option.label}
                </label>
              ))}
            </RadioGroup>
          </fieldset>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">
              <Trans>合成设备</Trans>
            </legend>
            <RadioGroup
              aria-label={t`合成设备`}
              className="flex flex-wrap"
              disabled={busy}
              value={device ?? "auto"}
              onValueChange={(value) => {
                if (value === "auto") onDevice(null);
                else if (value === "cpu" || value === "metal") onDevice(value);
              }}
            >
              {[
                { value: "auto", label: t`自动（推荐）` },
                { value: "cpu", label: "CPU" },
                ...(showMetal || device === "metal"
                  ? [{ value: "metal", label: "Metal" }]
                  : []),
              ].map((option) => (
                <label
                  key={option.value}
                  htmlFor={`${radioId}-${option.value}`}
                  className="flex items-center gap-2 rounded-md border p-2 text-sm"
                >
                  <RadioGroupItem
                    id={`${radioId}-${option.value}`}
                    value={option.value}
                    aria-label={option.label}
                  />
                  {option.label}
                </label>
              ))}
            </RadioGroup>
            {versionModels.length > 0 && (
              <p className="mt-2 text-xs wrap-break-word text-muted-foreground">
                <Trans>
                  当前版本使用 {chapterAudioModelList(versionModels)}
                </Trans>
              </p>
            )}
          </fieldset>
          {(mode === "narrator" || !analysisReady || onRegenerate) && (
            <Separator />
          )}
        </>
      )}
      {mode === "narrator" ? (
        <>
          {!narratorOnly && (
            <p className="text-xs text-muted-foreground">
              <Trans>旁白音色按语音模型分组，可在模型中心准备其他模型。</Trans>
            </p>
          )}
          <CharacterVoicePicker
            production
            selectImmediately
            defaultOpen={narratorOnly}
            workspaceId={projectId}
            targetKey="book-narrator"
            libraryVoices={[]}
            models={models.entries.filter((entry) =>
              supportsNarration(entry, device),
            )}
            busy={busy}
            studio={studio}
            current={narrator}
            targetLabel={t`旁白`}
            modelsLoading={models.loading}
            modelsError={!!models.error}
            onModelsRetry={() => void models.refresh()}
            onPick={onNarrator}
          />
        </>
      ) : !analysisReady ? (
        <Button
          className="self-start"
          disabled={analysisBusy}
          onClick={onListen}
        >
          {needsAnalysisModel ? t`选择模型` : t`多角色朗读`}
        </Button>
      ) : null}
      {!narratorOnly && onRegenerate && (
        <Button
          className="self-start"
          variant="outline"
          disabled={busy}
          onClick={onRegenerate}
        >
          <Trans>生成新版本</Trans>
        </Button>
      )}
    </div>
  );
}

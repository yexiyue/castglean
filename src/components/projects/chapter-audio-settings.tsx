import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import {
  CpuIcon,
  GpuCardIcon,
  ListMusicIcon,
  SparklesIcon,
  StopCircleIcon,
  UsersRoundIcon,
  UserVoiceIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type {
  ChapterAudioDeviceChoice,
  ChapterAudioMode,
  ChapterAudioModel,
  PlaybackMode,
  VoiceRef,
} from "@/lib/bindings";
import { chapterAudioModelList } from "@/lib/chapter-audio";
import { useDesktopSession } from "@/lib/desktop-session";
import { modelId } from "@/lib/models";
import { supportsNarration } from "@/lib/narrator-choice";
import { CharacterVoicePicker } from "./character-voice-picker";

export function ChapterAudioSettings({
  projectId,
  playback,
  onPlayback,
  autoStyle,
  onAutoStyle,
  mode,
  device,
  showMetal,
  versionModels,
  narrator,
  busy,
  settingsReady,
  analysisReady,
  narratorOnly = false,
  analysisBusy,
  needsAnalysisModel,
  onMode,
  onDevice,
  onNarrator,
  onOpenSpeechSettings,
  onListen,
  onRegenerate,
}: {
  projectId: string;
  playback: PlaybackMode;
  onPlayback: (mode: PlaybackMode) => void;
  autoStyle: boolean;
  onAutoStyle: (enabled: boolean) => void;
  mode: ChapterAudioMode;
  device: ChapterAudioDeviceChoice | null;
  showMetal: boolean;
  versionModels: ChapterAudioModel[];
  narrator: VoiceRef | null;
  busy: boolean;
  settingsReady: boolean;
  analysisReady: boolean;
  narratorOnly?: boolean;
  analysisBusy: boolean;
  needsAnalysisModel: boolean;
  onMode: (mode: ChapterAudioMode) => void;
  onDevice: (device: ChapterAudioDeviceChoice | null) => void;
  onNarrator: (voice: VoiceRef) => void;
  /** 打开朗读设置；默认以入口自身作为离开设置页后的焦点落点。 */
  onOpenSpeechSettings?: (entry: HTMLElement) => void;
  onListen: () => void;
  onRegenerate?: () => void;
}) {
  const { t } = useLingui();
  const radioId = useId();
  const models = useModelResources();
  const studio = useVoiceStudio();
  const { openSettings } = useDesktopSession();
  const deviceOptions: Array<{
    value: "auto" | ChapterAudioDeviceChoice;
    label: string;
    icon: ReactNode;
  }> = [
    { value: "auto", label: t`自动（推荐）`, icon: <SparklesIcon /> },
    { value: "cpu", label: "CPU", icon: <CpuIcon /> },
    ...(showMetal || device === "metal"
      ? [{ value: "metal" as const, label: "Metal", icon: <GpuCardIcon /> }]
      : []),
  ];
  function renderNarratorPicker(): ReactNode {
    return (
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
    );
  }
  if (narratorOnly)
    return <div className="min-h-0">{renderNarratorPicker()}</div>;

  const showMultiRoleAction = mode !== "narrator" && !analysisReady;
  const showFooter = showMultiRoleAction || !!onRegenerate;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4">
        <fieldset>
          <legend id={`${radioId}-mode`} className="mb-2 text-sm font-medium">
            <Trans>制作方式</Trans>
          </legend>
          <SegmentedControl
            aria-labelledby={`${radioId}-mode`}
            disabled={!settingsReady}
            value={mode}
            onValueChange={onMode}
            options={[
              {
                value: "narrator",
                label: t`单音色旁白`,
                icon: <UserVoiceIcon />,
              },
              {
                value: "multi_role",
                label: t`多角色`,
                icon: <UsersRoundIcon />,
              },
            ]}
          />
        </fieldset>
        <fieldset>
          <legend
            id={`${radioId}-playback`}
            className="mb-2 text-sm font-medium"
          >
            <Trans>播放方式</Trans>
          </legend>
          <SegmentedControl
            aria-labelledby={`${radioId}-playback`}
            value={playback}
            onValueChange={onPlayback}
            options={[
              {
                value: "continuous",
                label: t`连续播放`,
                icon: <ListMusicIcon />,
              },
              {
                value: "chapter",
                label: t`播完本章停止`,
                icon: <StopCircleIcon />,
              },
            ]}
          />
        </fieldset>
        <fieldset>
          <legend id={`${radioId}-device`} className="mb-2 text-sm font-medium">
            <Trans>合成设备</Trans>
          </legend>
          <SegmentedControl
            aria-labelledby={`${radioId}-device`}
            disabled={busy}
            value={device ?? "auto"}
            onValueChange={(value) => {
              if (value === "auto") onDevice(null);
              else onDevice(value);
            }}
            options={deviceOptions}
          />
          {versionModels.length > 0 && (
            <p className="mt-2 text-xs wrap-break-word text-muted-foreground">
              <Trans>当前版本使用 {chapterAudioModelList(versionModels)}</Trans>
            </p>
          )}
        </fieldset>
        <Separator />
        {mode === "narrator" && (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">
                <Trans comment="本书音频设置中的旁白音色分区标题">
                  旁白音色
                </Trans>
              </span>
              <button
                type="button"
                data-settings-opener="speech"
                className="cursor-pointer text-xs text-muted-foreground underline underline-offset-3 transition-colors hover:text-foreground"
                onClick={(event) =>
                  (
                    onOpenSpeechSettings ??
                    ((entry: HTMLElement) => openSettings("speech", entry))
                  )(event.currentTarget)
                }
              >
                <Trans comment="打开朗读设置，调整自动选择朗读模型的顺序">
                  调整自动选择的顺序
                </Trans>
              </button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              <Trans>旁白音色按语音模型分组，可在模型中心准备其他模型。</Trans>
            </p>
            {renderNarratorPicker()}
          </div>
        )}
        <NarrationStyleSetting
          mode={mode}
          checked={autoStyle}
          onChange={onAutoStyle}
          disabled={busy}
        />
      </div>
      {showFooter && (
        <div
          data-slot="panel-footer"
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/50 px-5 py-3.5"
        >
          {onRegenerate && (
            <Button variant="outline" disabled={busy} onClick={onRegenerate}>
              <Trans>生成新版本</Trans>
            </Button>
          )}
          {showMultiRoleAction && (
            <Button
              disabled={!settingsReady || analysisBusy}
              onClick={onListen}
            >
              {needsAnalysisModel ? t`选择模型` : t`多角色朗读`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function NarrationStyleSetting({
  mode,
  checked,
  onChange,
  disabled,
}: {
  mode: ChapterAudioMode;
  checked: boolean;
  onChange: (enabled: boolean) => void;
  disabled: boolean;
}) {
  const id = useId();
  const { entries } = useModelResources("analysis");
  const [model] = entries;
  const modelName = model?.name;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="cursor-pointer text-sm font-medium">
          <Trans>自动朗读风格</Trans>
        </label>
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled}
          aria-describedby={`${id}-description`}
        />
      </div>
      <div
        id={`${id}-description`}
        className="text-xs leading-5 text-muted-foreground"
      >
        <p>
          {mode === "narrator" ? (
            <Trans>新生成的旁白按情绪调整语气，无需大语言模型。</Trans>
          ) : (
            <Trans>
              分析角色归属时，大语言模型可按需查询台词情绪。生成时，旁白和角色会按各自音色调整语气。
            </Trans>
          )}
        </p>
        <p>
          <Trans>仅支持 Qwen 1.7B CustomVoice 和 VoxCPM 2B 的预置音色。</Trans>
        </p>
        <p>
          <Trans>两种制作方式共用此设置，已有录音不变。</Trans>
        </p>
        {checked && (
          <p>
            <Trans>使用其他音色、缺少模型或情绪不明确时，保持原声。</Trans>
          </p>
        )}
      </div>
      {checked && model && model.resource !== "Ready" && (
        <Link
          to="/models"
          search={{ model: modelId(model) }}
          className="w-fit text-xs underline underline-offset-3"
        >
          <Trans>在模型中心准备 {modelName}</Trans>
        </Link>
      )}
    </div>
  );
}

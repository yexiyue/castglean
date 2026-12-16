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
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { ChapterListening } from "@/hooks/use-chapter-listening";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStyleAnalysisMode } from "@/hooks/use-style-analysis-mode";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type {
  ByteRange,
  Chapter,
  ChapterAudioDeviceChoice,
  ChapterAudioMode,
  ChapterAudioModel,
  PlaybackMode,
  VoiceRef,
} from "@/lib/bindings";
import { chapterAudioModelList } from "@/lib/chapter-audio";
import { useDesktopSession } from "@/lib/desktop-session";
import { modelId } from "@/lib/models";
import { styleAnalysisModeLabels } from "@/lib/narration-style";
import { supportsNarration } from "@/lib/narrator-choice";
import {
  ChapterVoiceAuditions,
  useChapterVoiceAudition,
} from "./chapter-voice-auditions";
import { CharacterVoicePicker } from "./character-voice-picker";

export function ChapterAudioSettings({
  projectId,
  chapter,
  auditionRange,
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
  narratorOnly = false,
  onMode,
  onDevice,
  onNarrator,
  onOpenSpeechSettings,
  listening,
  onRegenerate,
}: {
  projectId: string;
  chapter: Chapter;
  auditionRange?: ByteRange;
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
  narratorOnly?: boolean;
  onMode: (mode: ChapterAudioMode) => void;
  onDevice: (device: ChapterAudioDeviceChoice | null) => void;
  onNarrator: (voice: VoiceRef) => void;
  /** 打开朗读设置；默认以入口自身作为离开设置页后的焦点落点。 */
  onOpenSpeechSettings?: (entry: HTMLElement) => void;
  listening: ChapterListening;
  onRegenerate?: () => void;
}) {
  const { t } = useLingui();
  const radioId = useId();
  const models = useModelResources();
  const studio = useVoiceStudio();
  const audition = useChapterVoiceAudition({
    projectId,
    chapter,
    key: "book-narrator",
    sourceRange: auditionRange,
    studio,
    models: models.entries,
  });
  const { openSettings } = useDesktopSession();
  const openSpeechSettings =
    onOpenSpeechSettings ??
    ((entry: HTMLElement) => openSettings("speech", entry));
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
      <>
        <CharacterVoicePicker
          production
          selectImmediately
          defaultOpen={narratorOnly}
          workspaceId={projectId}
          targetKey={audition.scope}
          libraryVoices={[]}
          models={models.entries.filter((entry) =>
            supportsNarration(entry, device),
          )}
          busy={busy || audition.reading || studio.pending}
          studio={studio}
          current={narrator}
          targetLabel={t`旁白`}
          modelsLoading={models.loading}
          modelsError={!!models.error}
          onModelsRetry={() => void models.refresh()}
          onAudition={audition.generate}
          onPick={onNarrator}
        />
        <ChapterVoiceAuditions
          studio={studio}
          models={models.entries}
          audition={audition}
          visible
          busy={busy}
          voice={narrator}
        />
      </>
    );
  }
  if (narratorOnly)
    return <div className="min-h-0">{renderNarratorPicker()}</div>;

  const showMultiRoleAction = mode === "multi_role";
  const showFooter = showMultiRoleAction || !!onRegenerate;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4">
        <FieldSet className="block">
          <FieldLegend
            variant="label"
            id={`${radioId}-mode`}
            className="mb-2 text-sm font-medium"
          >
            <Trans>制作方式</Trans>
          </FieldLegend>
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
        </FieldSet>
        <FieldSet className="block">
          <FieldLegend
            variant="label"
            id={`${radioId}-playback`}
            className="mb-2 text-sm font-medium"
          >
            <Trans>播放方式</Trans>
          </FieldLegend>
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
        </FieldSet>
        <FieldSet className="block">
          <FieldLegend
            variant="label"
            id={`${radioId}-device`}
            className="mb-2 text-sm font-medium"
          >
            <Trans>合成设备</Trans>
          </FieldLegend>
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
        </FieldSet>
        {mode === "narrator" && <Separator />}
        {mode === "narrator" && (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">
                <Trans comment="本书音频设置中的旁白音色分区标题">
                  旁白音色
                </Trans>
              </span>
              <Button
                variant="link"
                type="button"
                data-settings-opener="speech"
                className="h-auto p-0 text-xs whitespace-normal text-muted-foreground underline underline-offset-3 hover:text-foreground"
                onClick={(event) => openSpeechSettings(event.currentTarget)}
              >
                <Trans comment="打开朗读设置，调整自动选择朗读模型的顺序">
                  调整自动选择的顺序
                </Trans>
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              <Trans>旁白音色按语音模型分组，可在模型中心准备其他模型。</Trans>
            </p>
            {renderNarratorPicker()}
          </div>
        )}
        <NarrationStyleSetting
          checked={autoStyle}
          onChange={onAutoStyle}
          disabled={busy}
          mode={mode}
          onOpenSpeechSettings={openSpeechSettings}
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
              disabled={!settingsReady || listening.disabled}
              onClick={listening.start}
            >
              {listening.label}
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
  onOpenSpeechSettings,
}: {
  mode: ChapterAudioMode;
  checked: boolean;
  onChange: (enabled: boolean) => void;
  disabled: boolean;
  onOpenSpeechSettings: (entry: HTMLElement) => void;
}) {
  const { i18n } = useLingui();
  const id = useId();
  const { entries } = useModelResources("analysis");
  const narrator = mode === "narrator";
  const styleMode = useStyleAnalysisMode(checked && !narrator);
  const [model] = entries;
  const modelName = model?.name;
  const modeLabel =
    styleMode.mode && i18n._(styleAnalysisModeLabels[styleMode.mode]);
  const usesLocal = narrator || (styleMode.mode && styleMode.mode !== "llm");
  return (
    <Field className="gap-2">
      <div className="flex items-center justify-between gap-3">
        <FieldLabel htmlFor={id} className="cursor-pointer text-sm font-medium">
          <Trans>自动朗读风格</Trans>
        </FieldLabel>
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled}
          aria-describedby={`${id}-description`}
        />
      </div>
      <p
        id={`${id}-description`}
        className="text-xs leading-5 text-muted-foreground"
      >
        {narrator ? (
          <Trans>
            单音色旁白只用本地 Liudev 分析语气。未下载时按原声朗读，不调用 LLM。
          </Trans>
        ) : (
          <Trans>
            章节分析时标注语气。支持语气指令的音色会按标注朗读，其他音色保持原声。
          </Trans>
        )}
      </p>
      {checked && !narrator && styleMode.error === "read" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-destructive">
            <Trans>朗读语气分析方式读取失败。</Trans>
          </span>
          <Button size="xs" variant="outline" onClick={styleMode.refresh}>
            <Trans>重试读取</Trans>
          </Button>
        </div>
      )}
      {checked && !narrator && modeLabel && (
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
          <span>
            <Trans>分析方式：{modeLabel}</Trans>
          </span>
          <Button
            variant="link"
            type="button"
            data-settings-opener="speech-style"
            className="h-auto p-0 text-xs whitespace-normal text-inherit underline underline-offset-3 hover:text-foreground"
            onClick={(event) => onOpenSpeechSettings(event.currentTarget)}
          >
            <Trans>调整分析方式</Trans>
          </Button>
        </div>
      )}
      {checked && usesLocal && model && model.resource !== "Ready" && (
        <Link
          to="/models"
          search={{ model: modelId(model) }}
          className="w-fit text-xs underline underline-offset-3"
        >
          <Trans>在模型中心准备 {modelName}</Trans>
        </Link>
      )}
    </Field>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useId } from "react";
import { Disclosure } from "@/components/disclosure";
import { UsersRoundIcon, UserVoiceIcon } from "@/components/icons";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import type { ChapterListening } from "@/hooks/use-chapter-listening";
import type { ListeningManagement } from "@/hooks/use-listening-management";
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
import { styleAnalysisModeLabels } from "@/lib/narration-style";
import { supportsNarration } from "@/lib/narrator-choice";
import {
  ChapterVoiceAuditions,
  useChapterVoiceAudition,
} from "./chapter-voice-auditions";
import { CharacterVoicePicker } from "./character-voice-picker";
import { ListeningAheadSetting } from "./listening-ahead-setting";

export function ChapterAudioSettings({
  projectId,
  management,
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
  management?: ListeningManagement;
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

  const showMultiRoleAction = mode === "multi_role" && !listening.playbackInBar;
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
            fullWidth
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
                className="h-auto p-0 text-xs whitespace-normal text-muted-foreground hover:text-foreground hover:underline"
                onClick={(event) => openSpeechSettings(event.currentTarget)}
              >
                <Trans comment="打开朗读设置，调整自动选择朗读模型的顺序">
                  模型优先级
                </Trans>
              </Button>
            </div>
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
        <div className="flex items-center justify-between gap-3">
          <FieldLabel
            htmlFor={`${radioId}-playback`}
            className="cursor-pointer text-sm font-medium"
          >
            <Trans>自动播放下一章</Trans>
          </FieldLabel>
          <Switch
            id={`${radioId}-playback`}
            checked={playback === "continuous"}
            onCheckedChange={(enabled) =>
              onPlayback(enabled ? "continuous" : "chapter")
            }
          />
        </div>
        {management && (
          <ListeningAheadSetting
            key={management.ahead}
            management={management}
          />
        )}
        <SynthesisDevice
          device={device}
          showMetal={showMetal}
          onDevice={onDevice}
          busy={busy}
          versionModels={versionModels}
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

function SynthesisDevice({
  device,
  showMetal,
  versionModels,
  busy,
  onDevice,
}: {
  device: ChapterAudioDeviceChoice | null;
  showMetal: boolean;
  versionModels: ChapterAudioModel[];
  busy: boolean;
  onDevice: (device: ChapterAudioDeviceChoice | null) => void;
}) {
  const { t } = useLingui();
  const options = [
    { value: "auto" as const, label: t`自动（推荐）` },
    { value: "cpu" as const, label: "CPU" },
    ...(showMetal || device === "metal"
      ? [{ value: "metal" as const, label: "Metal" }]
      : []),
  ];
  const current = device ?? "auto";
  const title = t`合成设备`;
  return (
    <div className="border-t pt-3">
      <Disclosure
        className="-mx-1"
        title={
          <>
            {title}
            <span className="text-foreground">
              {options.find((option) => option.value === current)?.label}
            </span>
          </>
        }
      >
        <SegmentedControl
          className="mx-1 mt-2"
          aria-label={title}
          disabled={busy}
          value={current}
          onValueChange={(value) => onDevice(value === "auto" ? null : value)}
          options={options}
        />
        {versionModels.length > 0 && (
          <p className="mx-1 mt-2 text-xs wrap-anywhere text-muted-foreground">
            <Trans>当前版本使用 {chapterAudioModelList(versionModels)}</Trans>
          </p>
        )}
      </Disclosure>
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
  const { entries, refresh } = useModelResources("analysis");
  const narrator = mode === "narrator";
  const styleMode = useStyleAnalysisMode(checked && !narrator);
  const model = entries.find((entry) => entry.purpose === "emotion");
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
            只用本地 Liudev 调整语气，未下载时保持原声。不调用 LLM。
          </Trans>
        ) : (
          <Trans>按章节分析标注的语气朗读，不支持的音色保持原声。</Trans>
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
        <InlineModelPrompt
          entry={model}
          onReady={() => void refresh()}
          description={
            <Trans>下载 {modelName} 后即可自动按段落情绪调整朗读语气。</Trans>
          }
        />
      )}
    </Field>
  );
}

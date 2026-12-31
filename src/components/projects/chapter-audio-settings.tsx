import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useId, useState } from "react";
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
import { LibraryVoiceName } from "@/components/voices/library-voice-name";
import type { ChapterListening } from "@/hooks/use-chapter-listening";
import { useChapterVoiceBindings } from "@/hooks/use-chapter-voice-bindings";
import type { ListeningManagement } from "@/hooks/use-listening-management";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStyleAnalysisMode } from "@/hooks/use-style-analysis-mode";
import { useVoiceLibrary } from "@/hooks/use-voice-library";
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
import { styleAnalysisLabel } from "@/lib/narration-style";
import { auditionDevice } from "@/lib/voice-assignment";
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
  recordedNarrator,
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
  recordedNarrator: VoiceRef | null;
  /** 打开朗读设置；默认以入口自身作为离开设置页后的焦点落点。 */
  onOpenSpeechSettings?: (entry: HTMLElement) => void;
  listening: ChapterListening;
  onRegenerate?: () => void;
}) {
  const { t } = useLingui();
  const radioId = useId();
  const models = useModelResources();
  const studio = useVoiceStudio();
  const library = useVoiceLibrary(projectId);
  const { bindings, operations, reading, failed, refresh } =
    useChapterVoiceBindings(projectId);
  const binding = bindings.find((item) => item.target.kind === "narrator");
  const current = binding?.voice ?? narrator;
  const [draftRevision, setDraftRevision] = useState<number | null>(null);
  const dirty = draftRevision === operations.completion;
  const pending =
    !!operations.operation ||
    reading ||
    !!operations.profileOperation ||
    !!operations.identityOperation;
  const blocked = busy || dirty || pending || failed;
  const [auditionKey, setAuditionKey] = useState(0);

  const audition = useChapterVoiceAudition({
    mode,
    projectId,
    chapter,
    key: JSON.stringify([
      "book-narrator",
      operations.completion,
      device,
      auditionKey,
    ]),
    device,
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
        {failed ? (
          <Button variant="outline" onClick={() => void refresh()}>
            <Trans>重新读取旁白</Trans>
          </Button>
        ) : (
          <CharacterVoicePicker
            key={JSON.stringify([
              projectId,
              operations.completion,
              binding?.revision,
            ])}
            defaultOpen={narratorOnly}
            workspaceId={projectId}
            targetKey="book-narrator"
            libraryVoices={library.voices}
            libraryLoading={library.loading}
            models={models.entries.filter(
              (entry) =>
                entry.capabilities.reference_cloning ||
                !!auditionDevice(entry, device),
            )}
            busy={
              busy ||
              pending ||
              audition.reading ||
              studio.pending ||
              library.loading ||
              models.loading
            }
            studio={studio}
            current={current}
            suggested={!binding?.voice}
            invalid={!!binding?.voice && binding.validity !== "valid"}
            route={binding?.cloneRoute}
            device={device}
            targetLabel={t`旁白`}
            modelsLoading={models.loading}
            modelsError={!!models.error}
            onModelsRetry={() => void models.refresh()}
            onAudition={audition.generate}
            onDraftChange={(changed) => {
              setDraftRevision(changed ? operations.completion : null);
              setAuditionKey((n) => n + 1);
            }}
            onPick={(edit) => void operations.start({ kind: "narrator" }, edit)}
          />
        )}
        {library.error && (
          <Button variant="outline" onClick={() => void library.refresh()}>
            <Trans>重新读取音色库</Trans>
          </Button>
        )}
        {dirty && (
          <p className="text-xs text-muted-foreground">
            <Trans>应用后将用于全书新生成的旁白，已有录音保留。</Trans>
          </p>
        )}
        <ChapterVoiceAuditions
          libraryVoices={library.voices}
          studio={studio}
          models={models.entries}
          audition={audition}
          visible
          busy={busy}
          voice={current}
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
            disabled={!settingsReady || blocked}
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
        <div className="flex flex-col gap-2.5">
          <span className="text-sm font-medium">
            <Trans>本书旁白</Trans>
          </span>
          {renderNarratorPicker()}
        </div>
        {versionModels.length > 0 && (
          <div className="border-t pt-3 text-xs text-muted-foreground">
            <span className="mr-2 font-medium text-foreground">
              <Trans>当前录音</Trans>
            </span>
            {recordedNarrator && (
              <>
                {recordedNarrator.kind === "library" ? (
                  <LibraryVoiceName id={recordedNarrator.id} />
                ) : (
                  recordedNarrator.voice
                )}{" "}
                ·{" "}
              </>
            )}
            {chapterAudioModelList(versionModels)}
            <p className="mt-1">
              <Trans>生成新版本使用当前配音，已有录音仍可播放。</Trans>
            </p>
          </div>
        )}
        <NarrationStyleSetting
          unsupported={
            mode === "narrator" &&
            current?.kind === "preset" &&
            models.entries.some(
              (entry) =>
                entry.backend === current.backend &&
                entry.model === current.model &&
                !entry.capabilities.narration_style,
            )
          }
          clone={mode === "narrator" && current?.kind === "library"}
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
          busy={blocked}
        />
      </div>
      {showFooter && (
        <div
          data-slot="panel-footer"
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/50 px-5 py-3.5"
        >
          {onRegenerate && (
            <Button variant="outline" disabled={blocked} onClick={onRegenerate}>
              <Trans>生成新版本</Trans>
            </Button>
          )}
          {showMultiRoleAction && (
            <Button
              disabled={blocked || !settingsReady || listening.disabled}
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
  busy,
  onDevice,
}: {
  device: ChapterAudioDeviceChoice | null;
  showMetal: boolean;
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
      </Disclosure>
    </div>
  );
}

function NarrationStyleSetting({
  unsupported,
  clone,
  mode,
  checked,
  onChange,
  disabled,
  onOpenSpeechSettings,
}: {
  mode: ChapterAudioMode;
  unsupported: boolean;
  clone: boolean;
  checked: boolean;
  onChange: (enabled: boolean) => void;
  disabled: boolean;
  onOpenSpeechSettings: (entry: HTMLElement) => void;
}) {
  const { i18n } = useLingui();
  const id = useId();
  const { entries, refresh, hasSnapshot, error } =
    useModelResources("analysis");
  const narrator = mode === "narrator";
  const styleMode = useStyleAnalysisMode(checked && !narrator);
  const model = entries.find((entry) => entry.purpose === "emotion");
  const modeLabel =
    styleMode.mode && (styleMode.mode === "llm" || (hasSnapshot && !error))
      ? i18n._(styleAnalysisLabel(styleMode.mode, model?.resource === "Ready"))
      : null;
  const usesLocal = narrator || (styleMode.mode && styleMode.mode !== "llm");
  return (
    <Field className="gap-2">
      <div className="flex items-center justify-between gap-3">
        <FieldLabel htmlFor={id} className="cursor-pointer text-sm font-medium">
          <Trans>自动朗读风格</Trans>
        </FieldLabel>
        <Switch
          id={id}
          checked={!clone && checked}
          onCheckedChange={onChange}
          disabled={disabled || clone}
          aria-describedby={`${id}-description`}
        />
      </div>
      <p
        id={`${id}-description`}
        className="text-xs leading-5 text-muted-foreground"
      >
        {clone ? (
          <Trans>克隆音色沿用参考录音的风格。</Trans>
        ) : unsupported ? (
          <Trans>当前旁白音色不支持自动语气，朗读时保持原声。</Trans>
        ) : !checked ? (
          <Trans>自动朗读风格已关闭，朗读时保持原声。</Trans>
        ) : narrator ? (
          !hasSnapshot || error ? (
            <Trans>单音色旁白只用本地模型，不调用 LLM。</Trans>
          ) : model?.resource === "Ready" ? (
            <Trans>
              {model.name} 已下载，使用本地模型调整语气，不调用 LLM。
            </Trans>
          ) : (
            <Trans>本地模型未就绪，旁白保持原声，不调用 LLM。</Trans>
          )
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
      {!clone &&
        !unsupported &&
        checked &&
        usesLocal &&
        !error &&
        model &&
        model.resource !== "Ready" && (
          <InlineModelPrompt entry={model} onReady={() => void refresh()} />
        )}
    </Field>
  );
}

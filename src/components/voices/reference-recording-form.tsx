import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import {
  AudioLinesIcon,
  FileAudioIcon,
  LoaderCircleIcon,
  SparklesIcon,
  XIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  commands,
  type InferenceDevice,
  type StagedReferenceAudio,
} from "@/lib/bindings";
import { ASR_MODEL_ID } from "@/lib/models";
import type { StudioOperationRegistry } from "@/lib/studio-operations";
import { InlineVoicePreview } from "./inline-voice-preview";

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

type DraftValues = {
  method: string;
  name: string;
  description: string;
  transcript: string;
  text: string;
  engine: string;
  device: InferenceDevice | "";
  seed: string;
};

type ReferenceRecordingFormProps = {
  formId: string;
  form: UseFormReturn<DraftValues>;
  draft: DraftValues;
  update: (key: keyof DraftValues, value: string) => void;
  fieldError: (message?: string) => string | undefined;
  desktop: boolean;
  studioPending: boolean;
  operations: StudioOperationRegistry;
  asrReady: boolean;
  asrKnown: boolean;
  stagedAudio: StagedReferenceAudio | null;
  onStagedAudioChange: (next: StagedReferenceAudio | null) => void;
};

export function ReferenceRecordingForm({
  formId,
  form,
  draft,
  update,
  fieldError,
  desktop,
  studioPending,
  operations,
  asrReady,
  asrKnown,
  stagedAudio,
  onStagedAudioChange,
}: ReferenceRecordingFormProps) {
  const { t } = useLingui();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [transcribeNotice, setTranscribeNotice] = useState<string | null>(null);
  const transcribeSeq = useRef(0);

  const runTranscribe = async (audioId: string, onlyIfEmpty: boolean) => {
    const seq = ++transcribeSeq.current;
    setTranscribing(true);
    setTranscribeError(null);
    setTranscribeNotice(null);
    try {
      const result = await commands.transcribeVoiceReferenceAudio(audioId);
      if (transcribeSeq.current !== seq) return;
      const recognized = result.text.trim();
      if (!recognized) {
        setTranscribeNotice(t`未识别到有效语音，请手动填写转写。`);
        return;
      }
      if (!onlyIfEmpty || !form.getValues("transcript").trim()) {
        update("transcript", recognized);
      }
    } catch {
      if (transcribeSeq.current !== seq) return;
      setTranscribeError(
        t`自动识别失败，已保留当前转写内容，请重试或手动填写。`,
      );
    } finally {
      if (transcribeSeq.current === seq) {
        setTranscribing(false);
      }
    }
  };

  const handlePickAudio = async () => {
    if (!desktop || picking || studioPending || operations.reference) return;
    setPicking(true);
    setPickError(null);
    try {
      const picked = await commands.pickVoiceReferenceAudio();
      if (!picked) return;
      if (stagedAudio && stagedAudio.audio !== picked.audio) {
        void commands
          .discardVoiceReferenceAudio(stagedAudio.audio)
          .catch(() => {});
      }
      transcribeSeq.current++;
      setTranscribing(false);
      setTranscribeError(null);
      setTranscribeNotice(null);
      onStagedAudioChange(picked);
      if (asrReady && !form.getValues("transcript").trim()) {
        void runTranscribe(picked.audio, true);
      }
    } catch {
      setPickError(t`无法读取所选音频，请确认文件为 25 MiB 以内的有效音频。`);
    } finally {
      setPicking(false);
    }
  };

  const handleClearAudio = () => {
    if (!stagedAudio) return;
    transcribeSeq.current++;
    setTranscribing(false);
    setTranscribeError(null);
    setTranscribeNotice(null);
    setPickError(null);
    const audioId = stagedAudio.audio;
    onStagedAudioChange(null);
    void commands.discardVoiceReferenceAudio(audioId).catch(() => {});
  };

  const handleCreateCandidate = () => {
    if (!stagedAudio) return;
    void form.handleSubmit(async () => {
      const ok = await operations.startReference(
        stagedAudio.audio,
        draft.name,
        draft.description,
        draft.transcript,
      );
      if (ok) {
        setTranscribeError(null);
        setTranscribeNotice(null);
      }
    })();
  };

  return (
    <>
      <Field>
        <FieldLabel>
          <Trans comment="导入的参考音频文件">参考音频</Trans>
        </FieldLabel>
        {stagedAudio ? (
          <div className="flex flex-col gap-2 rounded-lg border bg-card px-3 py-2.5 text-sm">
            <div className="flex items-center gap-2">
              <FileAudioIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate font-medium">
                {stagedAudio.file_name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatDuration(stagedAudio.duration)}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={
                  !desktop || picking || transcribing || !!operations.reference
                }
                onClick={() => void handlePickAudio()}
              >
                <Trans>更换音频</Trans>
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t`移除参考音频`}
                disabled={picking || !!operations.reference}
                onClick={handleClearAudio}
              >
                <XIcon aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
            <InlineVoicePreview
              key={stagedAudio.audio}
              className="border-0 bg-transparent p-0"
              audioId={stagedAudio.audio}
              name={stagedAudio.file_name}
              label={t({
                comment: "播放已选择的参考录音",
                message: "试听录音",
              })}
              disabled={!desktop || picking || !!operations.reference}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-fit"
              disabled={
                !desktop || studioPending || picking || !!operations.reference
              }
              onClick={() => void handlePickAudio()}
            >
              <AudioLinesIcon aria-hidden="true" />
              <Trans comment="打开系统选择器导入参考音频">选择参考音频</Trans>
            </Button>
            <p className="text-xs leading-relaxed text-muted-foreground">
              <Trans>
                选择 25 MiB
                以内的非空音频（WAV、MP3、M4A、FLAC、OGG）。试听和保存参考录音无需下载模型。
              </Trans>
            </p>
          </div>
        )}
        {pickError && (
          <p role="alert" className="text-xs text-destructive">
            {pickError}
          </p>
        )}
      </Field>

      <Field data-invalid={!!form.formState.errors.transcript}>
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={`${formId}-5`}>
            <Trans comment="与参考音频完全对应的准确转写">准确转写</Trans>
          </FieldLabel>
          {transcribing ? (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <LoaderCircleIcon
                aria-hidden="true"
                className="size-3.5 animate-spin"
              />
              <Trans>正在识别参考录音…</Trans>
            </span>
          ) : (
            stagedAudio &&
            asrReady && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!desktop || picking || !!operations.reference}
                onClick={() => void runTranscribe(stagedAudio.audio, false)}
              >
                <SparklesIcon aria-hidden="true" className="size-3.5" />
                <Trans comment="使用本地 ASR 模型识别参考音频">自动识别</Trans>
              </Button>
            )
          )}
        </div>
        <Textarea
          id={`${formId}-5`}
          className="min-h-40 bg-card p-3 leading-relaxed"
          placeholder={t`逐字填写录音中的内容`}
          ref={form.register("transcript").ref}
          aria-invalid={!!form.formState.errors.transcript}
          aria-describedby={
            form.formState.errors.transcript
              ? `${formId}-transcript-error`
              : undefined
          }
          value={draft.transcript}
          onChange={(e) => {
            transcribeSeq.current++;
            if (transcribing) setTranscribing(false);
            setTranscribeNotice(null);
            update("transcript", e.target.value);
          }}
        />
        <FieldError id={`${formId}-transcript-error`}>
          {fieldError(form.formState.errors.transcript?.message)}
        </FieldError>
        {transcribeError && (
          <p role="alert" className="text-xs text-destructive">
            {transcribeError}
          </p>
        )}
        {transcribeNotice && !transcribeError && (
          <p role="status" className="text-xs text-muted-foreground">
            {transcribeNotice}
          </p>
        )}
        {asrKnown && !asrReady && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            <Trans>
              本地语音识别模型未就绪，可直接手动填写转写，或前往{" "}
              <Link
                to="/models"
                search={{ model: ASR_MODEL_ID }}
                className="underline underline-offset-4 hover:text-foreground"
              >
                模型中心
              </Link>{" "}
              准备 Qwen3-ASR 以启用自动识别。
            </Trans>
          </p>
        )}
      </Field>

      <Field data-invalid={!!form.formState.errors.description}>
        <FieldLabel htmlFor={`${formId}-recording-description`}>
          <Trans comment="参考录音音色的特征描述">声音描述</Trans>
        </FieldLabel>
        <Textarea
          id={`${formId}-recording-description`}
          className="min-h-20 bg-card p-3 leading-relaxed"
          placeholder={t`例如，温和沉稳的女声，适合旁白或讲述。`}
          ref={form.register("description").ref}
          aria-invalid={!!form.formState.errors.description}
          aria-describedby={
            form.formState.errors.description
              ? `${formId}-recording-description-error`
              : undefined
          }
          value={draft.description}
          onChange={(e) => update("description", e.target.value)}
        />
        <FieldError id={`${formId}-recording-description-error`}>
          {fieldError(form.formState.errors.description?.message)}
        </FieldError>
      </Field>

      <Button
        type="button"
        size="sm"
        className="w-fit self-end"
        disabled={
          !desktop ||
          studioPending ||
          picking ||
          transcribing ||
          !!operations.reference ||
          !stagedAudio
        }
        onClick={handleCreateCandidate}
      >
        {operations.reference?.busy ? (
          <LoaderCircleIcon
            aria-hidden="true"
            className="motion-safe:animate-spin"
          />
        ) : (
          <AudioLinesIcon aria-hidden="true" />
        )}
        <Trans comment="使用参考音频与转写建立录音候选">建立音色候选</Trans>
      </Button>
    </>
  );
}

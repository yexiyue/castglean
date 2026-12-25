import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type VoiceAnalysis,
} from "@/lib/bindings";
import { ASR_MODEL_ID } from "@/lib/models";
import type { StudioOperationRegistry } from "@/lib/studio-operations";
import { InlineVoicePreview } from "./inline-voice-preview";
import { VoiceAnalysisLine } from "./voice-analysis";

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
  llmReady: boolean;
  hasVoiceClassifier: boolean;
  analysisModelsKnown: boolean;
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
  llmReady,
  hasVoiceClassifier,
  analysisModelsKnown,
  stagedAudio,
  onStagedAudioChange,
}: ReferenceRecordingFormProps) {
  const { t, i18n } = useLingui();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [transcribeNotice, setTranscribeNotice] = useState<string | null>(null);
  const transcribeSeq = useRef(0);
  const [analysis, setAnalysis] = useState<VoiceAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [describeError, setDescribeError] = useState<string | null>(null);
  const [describeNotice, setDescribeNotice] = useState<string | null>(null);
  const analysisSeq = useRef(0);
  const describeSeq = useRef(0);
  const analyzedAudioRef = useRef<string | null>(null);

  const quickTraits = useMemo(
    () => [
      t`温暖柔和`,
      t`低沉浑厚`,
      t`清亮通透`,
      t`沉稳克制`,
      t`轻快活泼`,
      t`语速舒缓`,
    ],
    [t],
  );

  const runDescribe = useCallback(
    async (
      audioId: string,
      currentAnalysis: VoiceAnalysis | null,
      onlyIfEmpty: boolean,
    ) => {
      const seq = ++describeSeq.current;
      setDescribing(true);
      setDescribeError(null);
      setDescribeNotice(null);
      try {
        const currentDescription = form.getValues("description");
        const activeTraits = onlyIfEmpty
          ? []
          : quickTraits.filter((trait) => currentDescription.includes(trait));
        const transcript = form.getValues("transcript").trim() || null;
        const generated = await commands.describeVoiceReferenceAudio(
          audioId,
          currentAnalysis,
          transcript,
          activeTraits,
          i18n.locale,
        );
        if (describeSeq.current !== seq) return;
        if (!onlyIfEmpty || !form.getValues("description").trim()) {
          update("description", generated.description);
          if (generated.llm_fallback) {
            setDescribeNotice(
              t`AI 描述生成暂不可用，已根据录音分析生成基础描述。`,
            );
          } else if (generated.source === "llm") {
            setDescribeNotice(t`已结合录音分析与 AI 生成描述，可按听感微调。`);
          }
        }
      } catch {
        if (describeSeq.current !== seq) return;
        setDescribeError(t`自动生成声音描述失败，请重试或手动填写。`);
      } finally {
        if (describeSeq.current === seq) {
          setDescribing(false);
        }
      }
    },
    [form, i18n.locale, quickTraits, t, update],
  );

  const runAnalyze = useCallback(
    async (audioId: string, autoDescribeIfEmpty: boolean) => {
      const seq = ++analysisSeq.current;
      analyzedAudioRef.current = audioId;
      setAnalyzing(true);
      try {
        const measured = await commands.analyzeVoiceReferenceAudio(audioId);
        if (analysisSeq.current !== seq) return;
        setAnalysis(measured);
        setAnalyzing(false);
        if (autoDescribeIfEmpty && !form.getValues("description").trim()) {
          void runDescribe(audioId, measured, true);
        }
      } catch {
        if (analysisSeq.current !== seq) return;
        setAnalyzing(false);
      }
    },
    [form, runDescribe],
  );

  useEffect(() => {
    if (!stagedAudio) {
      analyzedAudioRef.current = null;
      setAnalysis(null);
      setAnalyzing(false);
      setDescribing(false);
      setDescribeError(null);
      setDescribeNotice(null);
      return;
    }
    if (desktop && analyzedAudioRef.current !== stagedAudio.audio) {
      void runAnalyze(stagedAudio.audio, false);
    }
  }, [desktop, runAnalyze, stagedAudio]);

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
      analysisSeq.current++;
      describeSeq.current++;
      setAnalysis(null);
      setAnalyzing(false);
      setDescribing(false);
      setDescribeError(null);
      setDescribeNotice(null);
      onStagedAudioChange(picked);
      if (asrReady && !form.getValues("transcript").trim()) {
        void runTranscribe(picked.audio, true);
      }
      void runAnalyze(picked.audio, !form.getValues("description").trim());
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
    analysisSeq.current++;
    describeSeq.current++;
    analyzedAudioRef.current = null;
    setAnalysis(null);
    setAnalyzing(false);
    setDescribing(false);
    setDescribeError(null);
    setDescribeNotice(null);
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
        setDescribeError(null);
        setDescribeNotice(null);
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
              variant="row"
              audioId={stagedAudio.audio}
              duration={stagedAudio.duration}
              allowExport={false}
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
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={`${formId}-recording-description`}>
            <Trans comment="参考录音音色的特征描述">声音描述</Trans>
          </FieldLabel>
          {analyzing ? (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <LoaderCircleIcon
                aria-hidden="true"
                className="size-3.5 animate-spin"
              />
              <Trans>正在分析音色…</Trans>
            </span>
          ) : describing ? (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <LoaderCircleIcon
                aria-hidden="true"
                className="size-3.5 animate-spin"
              />
              <Trans>正在生成描述…</Trans>
            </span>
          ) : (
            stagedAudio && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!desktop || picking || !!operations.reference}
                onClick={() =>
                  void runDescribe(stagedAudio.audio, analysis, false)
                }
              >
                <SparklesIcon aria-hidden="true" className="size-3.5" />
                {llmReady ? (
                  <Trans comment="结合本地音色分析与 AI 生成声音描述">
                    AI 生成描述
                  </Trans>
                ) : (
                  <Trans comment="根据本地音色分析生成基础声音描述">
                    自动生成描述
                  </Trans>
                )}
              </Button>
            )
          )}
        </div>
        {analysis && <VoiceAnalysisLine row={analysis} />}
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
          onChange={(e) => {
            describeSeq.current++;
            if (describing) setDescribing(false);
            setDescribeNotice(null);
            update("description", e.target.value);
          }}
        />
        <div className="flex flex-wrap gap-1.5">
          {quickTraits.map((trait) => (
            <Button
              key={trait}
              type="button"
              variant="outline"
              className="rounded-md text-muted-foreground shadow-none hover:text-foreground"
              size="xs"
              disabled={draft.description.includes(trait)}
              onClick={() => {
                describeSeq.current++;
                if (describing) setDescribing(false);
                setDescribeNotice(null);
                const separator =
                  !draft.description ||
                  /[\s，。！？、,.!?]$/u.test(draft.description)
                    ? ""
                    : i18n.locale.startsWith("zh")
                      ? "，"
                      : ", ";
                update("description", draft.description + separator + trait);
                form.setFocus("description");
              }}
            >
              {trait}
            </Button>
          ))}
        </div>
        <FieldError id={`${formId}-recording-description-error`}>
          {fieldError(form.formState.errors.description?.message)}
        </FieldError>
        {describeError && (
          <p role="alert" className="text-xs text-destructive">
            {describeError}
          </p>
        )}
        {describeNotice && !describeError && (
          <p role="status" className="text-xs text-muted-foreground">
            {describeNotice}
          </p>
        )}
        {stagedAudio && analysisModelsKnown && !hasVoiceClassifier && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            <Trans>
              未准备性别与年龄分析模型，当前仅使用基础声学特征；可前往{" "}
              <Link
                to="/models"
                search={{ model: "voice-analysis/speaker-gender" }}
                className="underline underline-offset-4 hover:text-foreground"
              >
                模型中心
              </Link>{" "}
              按需准备。
            </Trans>
          </p>
        )}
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
          describing ||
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

import { Trans, useLingui } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { UseFormReturn } from "react-hook-form";
import { Disclosure } from "@/components/disclosure";
import {
  AudioLinesIcon,
  FileAudioIcon,
  LoaderCircleIcon,
  SparklesIcon,
  XIcon,
} from "@/components/icons";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useDragImport } from "@/hooks/use-drag-import";
import {
  commands,
  type InferenceDevice,
  type StagedReferenceAudio,
  type VoiceAnalysis,
} from "@/lib/bindings";
import {
  audioFormat,
  type CloneAnalyticsEvents,
  durationBucket,
} from "@/lib/clone-analytics";
import { useWorkspaceState } from "@/lib/desktop-session";
import type { ModelEntry } from "@/lib/models";
import type { StudioOperationRegistry } from "@/lib/studio-operations";
import {
  currentCloneEpoch,
  captureAnalyticsEvent as track,
} from "@/lib/telemetry";
import { InlineVoicePreview } from "./inline-voice-preview";
import { ReferenceClipEditor } from "./reference-clip-editor";
import { ReferenceRecorder } from "./reference-recorder";
import { VoiceAnalysisLine } from "./voice-analysis";

// Compare Unicode code points in linear time, including pure insertions/deletions.
function TranscriptComparison({
  current,
  recognized,
}: {
  current: string;
  recognized: string;
}) {
  const a = Array.from(current);
  const b = Array.from(recognized);
  const length = Math.min(a.length, b.length);
  let start = 0;
  let tail = 0;
  while (start < length && a[start] === b[start]) start++;
  while (
    tail < length - start &&
    a[a.length - tail - 1] === b[b.length - tail - 1]
  )
    tail++;
  return (
    <div
      className="grid gap-1 wrap-anywhere whitespace-pre-wrap"
      data-slot="transcript-difference"
    >
      {a.length > 0 && (
        <p>
          <Trans>当前文字</Trans> · {a.slice(0, start).join("")}
          <del className="bg-destructive/10 text-destructive">
            {a.slice(start, a.length - tail).join("")}
          </del>
          {a.slice(a.length - tail).join("")}
        </p>
      )}
      <p>
        <Trans>识别结果</Trans> · {b.slice(0, start).join("")}
        <ins className="bg-accent font-medium">
          {b.slice(start, b.length - tail).join("")}
        </ins>
        {b.slice(b.length - tail).join("")}
      </p>
    </div>
  );
}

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

type QueuedRecording = {
  clip: StagedReferenceAudio;
  source: "file" | "mic";
  original: StagedReferenceAudio | null;
  history: StagedReferenceAudio[];
  transcript: string;
  description: string;
};

type ReferenceRecordingFormProps = {
  nameField: ReactNode;
  suggestedName: () => string;
  resetClip: Ref<() => void>;
  onCreated: () => void;
  onCapturing: (active: boolean) => void;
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
  asrModel?: ModelEntry;
  llmReady: boolean;
  hasVoiceClassifier: boolean;
  voiceAnalysisModel?: ModelEntry | null;
  analysisModelsKnown: boolean;
  onRefreshModels?: () => void;
  stagedAudio: StagedReferenceAudio | null;
  onStagedAudioChange: (next: StagedReferenceAudio | null) => void;
};

export function ReferenceRecordingForm({
  resetClip,
  nameField,
  suggestedName,
  onCreated,
  onCapturing,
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
  asrModel,
  llmReady,
  hasVoiceClassifier,
  voiceAnalysisModel,
  analysisModelsKnown,
  onRefreshModels,
  stagedAudio,
  onStagedAudioChange,
}: ReferenceRecordingFormProps) {
  const { t, i18n } = useLingui();
  const [picking, setPicking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [pendingEdit, setPendingEdit] = useState(false);
  const [recorder, setRecorder] = useState(false);
  const [prefill, setPrefill] = useState(false);
  const showText =
    prefill || !!stagedAudio || !!draft.transcript || !!draft.description;
  useEffect(() => {
    operations.setDraftDirty("studio:capture", recording);
    return () => operations.setDraftDirty("studio:capture", false);
  }, [operations, recording]);
  const [online, setOnline] = useState(false);
  const search = useSearch({ from: "/voices/new" });
  const entry = search.entry ?? (search.model ? "model_center" : "other");
  const [quality, setQuality] =
    useState<CloneAnalyticsEvents["voice_reference_ready"]["quality"]>(
      "unknown",
    );
  const silent = quality === "retake";
  const [lastCheck, setLastCheck] = useWorkspaceState(
    "voice-studio",
    "quality-check",
    "",
  );
  const [lastReady, setLastReady] = useWorkspaceState(
    "voice-studio",
    "ready",
    "",
  );
  const [scriptText, setScriptText] = useWorkspaceState(
    "voice-studio",
    "script-text",
    "",
  );
  const reportQuality = useCallback(
    (
      fields: Omit<
        CloneAnalyticsEvents["voice_reference_quality_checked"],
        "source_kind"
      >,
    ) => {
      setQuality(fields.quality);
    },
    [],
  );
  const [asrUsed, setAsrUsed] = useWorkspaceState(
    "voice-studio",
    "asr-used",
    false,
  );
  const [confirmed, setConfirmed] = useState(false);
  const [previousText, setPreviousText] = useWorkspaceState(
    "voice-studio",
    "previous-text",
    "",
  );
  const [recognized, setRecognized] = useWorkspaceState(
    "voice-studio",
    "recognized",
    "",
  );
  const [automaticName, setAutomaticName] = useWorkspaceState(
    "voice-studio",
    "suggested-reference-name",
    "",
  );
  const [lastDescription, setLastDescription] = useWorkspaceState(
    "voice-studio",
    "automatic-description",
    "",
  );
  const [lastAudio, setLastAudio] = useWorkspaceState<string | null>(
    "voice-studio",
    "previous-audio",
    null,
  );
  const [history, setHistory] = useWorkspaceState<StagedReferenceAudio[]>(
    "voice-studio",
    "clip-history",
    [],
  );
  const [original, setOriginal] =
    useWorkspaceState<StagedReferenceAudio | null>(
      "voice-studio",
      "original-audio",
      null,
    );
  const [source, setSource] = useWorkspaceState<"file" | "mic">(
    "voice-studio",
    "source",
    "file",
  );
  const importKey = useRef<string | null>(null);
  const stopImport = useCallback(() => {
    const key = importKey.current;
    importKey.current = null;
    if (key) void commands.cancelVoiceReferenceImport(key).catch(() => {});
  }, []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopImport();
      transcribeSeq.current++;
      analysisSeq.current++;
      describeSeq.current++;
    };
  }, [stopImport]);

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
        const transmit = !onlyIfEmpty && online && llmReady;
        const transcript = transmit
          ? Array.from(form.getValues("transcript").trim())
              .slice(0, 120)
              .join("") || null
          : null;
        const generated = await commands.describeVoiceReferenceAudio(
          audioId,
          currentAnalysis,
          transcript,
          activeTraits,
          i18n.locale,
          transmit,
        );
        if (describeSeq.current !== seq) return;
        if (
          form.getValues("description") === currentDescription &&
          (!onlyIfEmpty || !currentDescription.trim())
        ) {
          setLastDescription(generated.description);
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
    [
      form,
      i18n.locale,
      quickTraits,
      t,
      update,
      online,
      llmReady,
      setLastDescription,
    ],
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
      void runAnalyze(stagedAudio.audio, true);
    }
  }, [desktop, runAnalyze, stagedAudio]);

  const transcriptEdit = useRef(0);
  const runTranscribe = async (audioId: string) => {
    const initialEdit = transcriptEdit.current;
    const epoch = currentCloneEpoch();
    const report = (
      properties: CloneAnalyticsEvents["voice_reference_transcription_result"],
    ) => {
      if (epoch !== null && epoch === currentCloneEpoch())
        track("voice_reference_transcription_result", properties);
    };
    const seq = ++transcribeSeq.current;
    setTranscribing(true);
    setTranscribeError(null);
    setTranscribeNotice(null);
    try {
      const result = await commands.transcribeVoiceReferenceAudio(audioId);
      if (transcribeSeq.current !== seq) return;
      const recognized = result.text.trim();
      setRecognized(recognized);
      const current = form.getValues("transcript").trim();
      report({
        outcome: recognized ? "success" : "failed",
        mismatch:
          current && recognized
            ? current === recognized
              ? "no"
              : "yes"
            : "unknown",
      });

      if (!recognized) {
        setTranscribeNotice(t`未识别到有效语音，请手动填写转写。`);
        return;
      }
      if (
        initialEdit === transcriptEdit.current &&
        !form.getValues("transcript").trim()
      ) {
        setConfirmed(false);
        setAsrUsed(true);
        update("transcript", recognized);
      }
    } catch {
      if (transcribeSeq.current !== seq) return;
      report({
        outcome: "failed",
        mismatch: "unknown",
      });
      setTranscribeError(
        t`自动识别失败，已保留当前转写内容，请重试或手动填写。`,
      );
    } finally {
      if (transcribeSeq.current === seq) {
        setTranscribing(false);
      }
    }
  };

  const discard = (item: StagedReferenceAudio | null) => {
    if (item)
      void commands.discardVoiceReferenceAudio(item.audio).catch(() => {});
  };
  const replaceAudio = (
    picked: StagedReferenceAudio | null,
    kind: "file" | "mic" | "edit" | "restore" | "undo",
    script = "",
    queued?: QueuedRecording,
  ) => {
    if (!mounted.current) {
      discard(picked);
      return;
    }
    const current = operations.stagedReference;
    setPendingEdit(false);
    if (queued) {
      setOriginal(queued.original);
      setHistory(queued.history);
    } else if (kind === "edit") {
      if (!original) setOriginal(current);
      else if (current && current.audio !== original.audio) {
        if (history.length === 4) discard(history[0]);
        setHistory([...history.slice(-3), current]);
      }
    } else if (kind === "undo") {
      discard(current);
      setHistory(history.slice(0, -1));
    } else {
      for (const clip of history) discard(clip);
      setHistory([]);
      if (original && original.audio !== picked?.audio) discard(original);
      if (current && current.audio !== picked?.audio) discard(current);
      setOriginal(null);
    }
    if (kind === "file" || kind === "mic") {
      setSource(kind);
      operations.previews.replace(picked ? kind : null);
    } else if (kind === "undo" || kind === "restore")
      operations.previews.reverted(kind === "restore");
    setAsrUsed(false);
    transcribeSeq.current++;
    analysisSeq.current++;
    describeSeq.current++;
    setConfirmed(false);
    setOnline(false);
    setQuality("unknown");
    setScriptText(script);
    setRecognized("");
    setTranscribing(false);
    setTranscribeError(null);
    setTranscribeNotice(null);
    setAnalysis(null);
    setAnalyzing(false);
    setDescribing(false);
    setDescribeError(null);
    setDescribeNotice(null);
    setPickError(null);
    analyzedAudioRef.current = null;
    const previous = form.getValues("transcript");
    if (picked && !form.getValues("name").trim()) {
      const name = suggestedName();
      setAutomaticName(name);
      update("name", name);
    }
    if (queued) {
      setPreviousText("");
      update("transcript", queued.transcript);
      update("description", queued.description);
    } else if (lastAudio || current || script) {
      if (previous.trim()) setPreviousText(previous);
      update("transcript", script);
      if (form.getValues("description") === lastDescription)
        update("description", "");
    }
    setPrefill(false);
    setLastAudio(picked?.audio ?? null);
    onStagedAudioChange(picked);
    if (picked) {
      if (asrReady) void runTranscribe(picked.audio);
      void runAnalyze(picked.audio, true);
    }
  };
  const [waiting, setWaiting] = useWorkspaceState<QueuedRecording[]>(
    "voice-studio",
    "waiting",
    [],
  );
  const [failed, setFailed] = useState<
    { id: string; file: string; limit: boolean }[]
  >([]);
  const releaseQueued = (item: QueuedRecording) => {
    discard(item.clip);
    discard(item.original);
    for (const clip of item.history) discard(clip);
  };
  const pickerVersion = useRef(0);
  const cancelPick = () => {
    pickerVersion.current++;
    stopImport();
    setPicking(false);
  };
  useImperativeHandle(resetClip, () => () => {
    cancelPick();
    replaceAudio(null, "file");
    for (const item of waiting) releaseQueued(item);
    setWaiting([]);
    setFailed([]);
    setPreviousText("");
    setLastDescription("");
    setAutomaticName("");
    setRecorder(false);
    operations.setDraftDirty("studio:waiting", false);
  });
  const handlePickAudio = async (dropped = false, retryId?: string) => {
    if (
      !desktop ||
      picking ||
      studioPending ||
      operations.reference ||
      recording
    )
      return;
    if (importKey.current) return;
    const key = crypto.randomUUID();
    importKey.current = key;
    const epoch = currentCloneEpoch();
    const seq = ++pickerVersion.current;
    setPicking(true);
    setPickError(null);
    track("voice_clone_source_selected", { entry, source_kind: "file" });
    try {
      const batch = await commands.pickVoiceReferenceAudio(dropped, key);
      const cancelled = seq !== pickerVersion.current || !mounted.current;
      const errors: { id: string; file: string; limit: boolean }[] = [];
      const next: StagedReferenceAudio[] = [];
      for (const item of batch) {
        const clip = item.kind === "ready" ? item.clip : null;
        const file =
          item.kind === "ready" ? item.clip.file_name : item.file_name;
        const limit = item.kind === "failed" && item.limit;
        const stopped = cancelled || item.kind === "cancelled";
        if (epoch !== null && epoch === currentCloneEpoch())
          track("voice_reference_import_result", {
            outcome: stopped ? "cancelled" : clip ? "success" : "failed",
            format: audioFormat(file),
            duration_bucket: durationBucket(clip?.duration),
            reason: clip || stopped ? undefined : limit ? "limit" : "format",
          });
        if (stopped) discard(clip);
        else if (clip) next.push(clip);
        else errors.push({ id: crypto.randomUUID(), file, limit });
      }
      if (cancelled || !batch.length) return;
      setFailed((old) =>
        retryId ? [...old.filter((f) => f.id !== retryId), ...errors] : errors,
      );
      if (!next.length) return;
      const first = retryId && stagedAudio ? undefined : next.shift();
      if (first) replaceAudio(first, "file");
      const queue: QueuedRecording[] = next.map((clip) => ({
        clip,
        source: "file",
        original: null,
        history: [],
        transcript: "",
        description: "",
      }));
      setWaiting([...waiting, ...queue]);
      operations.setDraftDirty(
        "studio:waiting",
        waiting.length + queue.length > 0,
      );
    } catch (error) {
      if (seq === pickerVersion.current && mounted.current)
        setPickError(
          error === "import_busy"
            ? t`上次导入正在结束，请稍后重试。`
            : error === "batch_limit"
              ? t`一次最多选择 8 个文件。`
              : t`无法读取录音。请选择 25 MiB 以内、时长不超过 10 分钟的有效音频。`,
        );
    } finally {
      if (importKey.current === key) importKey.current = null;
      if (seq === pickerVersion.current && mounted.current) setPicking(false);
    }
  };
  const dragging = useDragImport(() => {
    void handlePickAudio(true);
  }, "clone_error");
  const removeWaiting = (item: QueuedRecording, use: boolean) => {
    const rest = waiting.filter((w) => w.clip.audio !== item.clip.audio);
    if (use) {
      if (stagedAudio)
        rest.push({
          clip: stagedAudio,
          source,
          original,
          history,
          transcript: form.getValues("transcript"),
          description: form.getValues("description"),
        });
      replaceAudio(item.clip, item.source, "", item);
    } else releaseQueued(item);
    setWaiting(rest);
    operations.setDraftDirty("studio:waiting", rest.length > 0);
  };
  const handleCreateCandidate = () => {
    if (!stagedAudio || !confirmed || silent || recording || pendingEdit)
      return;
    void form.handleSubmit(async () => {
      if (operations.stagedReference?.audio !== stagedAudio.audio) return;
      const metrics = operations.previews.ready(
        asrUsed,
        asrUsed && draft.transcript !== recognized,
        quality,
      );
      if (lastReady !== stagedAudio.audio) {
        setLastReady(stagedAudio.audio);
        track("voice_reference_ready", {
          source_kind: source,
          quality,
          edited: !!original,
          ...metrics,
          text_source:
            draft.transcript === scriptText && scriptText
              ? "script"
              : draft.transcript === recognized && recognized
                ? "asr"
                : "manual",
        });
      }
      const ok = await operations.startReference(
        confirmed,
        stagedAudio.audio,
        draft.name,
        draft.description,
        draft.transcript,
        source,
      );
      if (ok) {
        // Keep manual corrections, including edits made while awaiting the receipt.
        const current = form.getValues();
        if (automaticName && current.name === automaticName) update("name", "");
        if (asrUsed && current.transcript === recognized)
          update("transcript", "");
        if (lastDescription && current.description === lastDescription)
          update("description", "");
        setAutomaticName("");
        setLastDescription("");
        setAsrUsed(false);
        onCreated();
        for (const clip of history) discard(clip);
        setHistory([]);
        discard(original);
        setOriginal(null);
        setConfirmed(false);
        setPreviousText("");
        setRecognized("");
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
        <div className="flex flex-wrap gap-2">
          {!recorder && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !desktop || picking || studioPending || !!operations.reference
              }
              onClick={() => {
                track("voice_clone_source_selected", {
                  entry,
                  source_kind: "mic",
                });
                setRecorder(true);
              }}
            >
              <AudioLinesIcon aria-hidden="true" />
              <Trans>麦克风录音</Trans>
            </Button>
          )}
          {!stagedAudio && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !desktop ||
                picking ||
                studioPending ||
                !!operations.reference ||
                recording
              }
              title={t`WAV、MP3、M4A、AAC、FLAC、OGG。每批最多 8 个文件，共 100 MiB。`}
              onClick={() => void handlePickAudio()}
            >
              <FileAudioIcon aria-hidden="true" />
              <Trans>选择参考音频</Trans>
            </Button>
          )}
          {!showText && !recorder && desktop && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => {
                setPrefill(true);
                requestAnimationFrame(() => form.setFocus("transcript"));
              }}
            >
              <Trans>先填写文字</Trans>
            </Button>
          )}
        </div>
        {desktop && ((!stagedAudio && !recorder) || dragging) && (
          <p
            className={
              dragging
                ? "text-xs text-primary"
                : "text-xs text-muted-foreground"
            }
          >
            {dragging
              ? t`松开以导入音频`
              : t`建议使用安静环境下的单人录音。可拖入音频，每段最多 10 分钟、25 MiB。`}
          </p>
        )}
        {picking && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="w-fit"
            onClick={cancelPick}
          >
            <Trans>取消导入</Trans>
          </Button>
        )}
        {failed.length > 0 && (
          <ul role="alert" className="text-xs text-destructive">
            {failed.map(({ id, file, limit }) => (
              <li className="break-all" key={id}>
                {file} · {limit ? t`超出导入限制` : t`文件损坏或格式不支持`}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={recording || picking || !!operations.reference}
                  onClick={() => void handlePickAudio(false, id)}
                >
                  <Trans>重新选择文件</Trans>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {waiting.length > 0 && (
          <ul className="divide-y text-sm">
            {waiting.map((item) => (
              <li
                key={item.clip.audio}
                className="flex min-w-0 items-center gap-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate">
                  {item.clip.file_name}
                </span>
                <span className="text-xs tabular-nums">
                  {formatDuration(item.clip.duration)}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={
                    recording ||
                    picking ||
                    pendingEdit ||
                    !!operations.reference
                  }
                  onClick={() => removeWaiting(item, true)}
                >
                  {stagedAudio ? t`切换录音` : t`使用这段录音`}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={recording || picking}
                  onClick={() => removeWaiting(item, false)}
                >
                  <Trans>移除</Trans>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {recorder && (
          <ReferenceRecorder
            onClose={() => setRecorder(false)}
            onBusy={(value) => {
              setRecording(value);
              onCapturing(value);
            }}
            onRecorded={(clip, text) => replaceAudio(clip, "mic", text)}
          />
        )}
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
                  !desktop || recording || picking || !!operations.reference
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
                disabled={recording || picking || !!operations.reference}
                onClick={() => replaceAudio(null, "file")}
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
              disabled={
                !desktop || recording || picking || !!operations.reference
              }
            />
            <ReferenceClipEditor
              key={`editor-${stagedAudio.audio}`}
              audio={stagedAudio.audio}
              onPendingChange={setPendingEdit}
              onQuality={reportQuality}
              source={source}
              checkedAudio={lastCheck}
              setCheckedAudio={setLastCheck}
              disabled={recording || picking || !!operations.reference}
              onOffered={() => operations.previews.offered()}
              onEdit={(clip, changes) => {
                operations.previews.edited(changes);
                replaceAudio(clip, "edit");
              }}
            />
            {history.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={recording || picking || !!operations.reference}
                onClick={() =>
                  replaceAudio(history[history.length - 1], "undo")
                }
              >
                <Trans>撤销上次处理</Trans>
              </Button>
            )}
            {original && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={recording || picking || !!operations.reference}
                onClick={() => replaceAudio(original, "restore")}
              >
                <Trans>恢复原始录音</Trans>
              </Button>
            )}
          </div>
        ) : null}
        {pickError && (
          <p role="alert" className="text-xs text-destructive">
            {pickError}
          </p>
        )}
      </Field>

      {nameField}
      {showText && (
        <>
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
                    disabled={
                      !desktop || recording || picking || !!operations.reference
                    }
                    onClick={() => void runTranscribe(stagedAudio.audio)}
                  >
                    <SparklesIcon aria-hidden="true" className="size-3.5" />
                    <Trans comment="使用本地 ASR 模型识别参考音频">
                      自动识别
                    </Trans>
                  </Button>
                )
              )}
            </div>
            <Textarea
              id={`${formId}-5`}
              className="min-h-20 bg-card p-3 leading-relaxed"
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
                setConfirmed(false);
                transcriptEdit.current++;
                setTranscribeNotice(null);
                update("transcript", e.target.value);
              }}
            />
            <FieldError id={`${formId}-transcript-error`}>
              {fieldError(form.formState.errors.transcript?.message)}
            </FieldError>
            {previousText && previousText !== draft.transcript && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Trans>录音已更换，请核对转写。</Trans>
                <Button
                  variant="outline"
                  type="button"
                  size="xs"
                  onClick={() => {
                    update("transcript", previousText);
                    setConfirmed(false);
                    setPreviousText("");
                  }}
                >
                  <Trans>沿用上一段文字</Trans>
                </Button>
              </div>
            )}
            {recognized && recognized !== draft.transcript && (
              <div className="grid gap-1 text-sm">
                <span className="text-muted-foreground">
                  <Trans>识别结果与当前文字不同</Trans>
                </span>
                <TranscriptComparison
                  current={draft.transcript}
                  recognized={recognized}
                />
                <Button
                  variant="outline"
                  type="button"
                  size="xs"
                  className="w-fit"
                  onClick={() => {
                    setPreviousText(draft.transcript);
                    setAsrUsed(true);
                    update("transcript", recognized);
                    setConfirmed(false);
                  }}
                >
                  <Trans>采用识别结果</Trans>
                </Button>
              </div>
            )}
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
            {stagedAudio && asrKnown && !asrReady && (
              <Disclosure title={<Trans>启用本地自动识别</Trans>}>
                <InlineModelPrompt
                  entry={asrModel}
                  onReady={onRefreshModels}
                  description={
                    <Trans>
                      下载 Qwen3-ASR
                      即可自动识别参考录音文本，也可以直接手动填写。
                    </Trans>
                  }
                />
              </Disclosure>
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
                    disabled={
                      !desktop || recording || picking || !!operations.reference
                    }
                    onClick={() =>
                      void runDescribe(stagedAudio.audio, analysis, false)
                    }
                  >
                    <SparklesIcon aria-hidden="true" className="size-3.5" />
                    {llmReady && online ? (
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
            <Disclosure title={<Trans>声音特征与描述选项</Trans>}>
              <div className="mt-3 flex flex-col gap-3">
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
                        update(
                          "description",
                          draft.description + separator + trait,
                        );
                        form.setFocus("description");
                      }}
                    >
                      {trait}
                    </Button>
                  ))}
                </div>
                {analysis && <VoiceAnalysisLine row={analysis} />}
                {llmReady && stagedAudio && (
                  <FieldLabel
                    htmlFor="voice-clip-online"
                    className="flex items-start gap-2 text-xs text-muted-foreground"
                  >
                    <Checkbox
                      id="voice-clip-online"
                      checked={online}
                      onCheckedChange={(value) => {
                        setOnline(value);
                        if (!value && describing) {
                          describeSeq.current++;
                          setDescribing(false);
                        }
                      }}
                    />
                    <Trans>
                      允许点击 AI 生成描述时发送转写前 120
                      字、所选特征、音高、语调、频谱和估计的年龄段与性别。仅发送给已配置的语言模型，不发送录音或声纹。
                    </Trans>
                  </FieldLabel>
                )}
                {stagedAudio && analysisModelsKnown && !hasVoiceClassifier && (
                  <InlineModelPrompt
                    entry={voiceAnalysisModel}
                    onReady={onRefreshModels}
                    description={
                      <Trans>
                        下载声音特征模型即可自动识别性别与听感年龄，当前仅使用基础声学特征。
                      </Trans>
                    }
                  />
                )}
              </div>
            </Disclosure>
          </Field>

          {stagedAudio && (
            <>
              <FieldLabel
                htmlFor="voice-clip-rights"
                className="flex items-start gap-2 text-sm"
              >
                <Checkbox
                  id="voice-clip-rights"
                  checked={confirmed}
                  onCheckedChange={setConfirmed}
                  disabled={recording || transcribing || !!operations.reference}
                />
                <Trans>我有权使用这段录音，并已核对转写。</Trans>
              </FieldLabel>
              <p className="text-xs text-muted-foreground">
                <Trans>
                  录音仅保留在本机。退出后清除草稿，已保存的音色可在音色中心删除。
                </Trans>
              </p>
              {pendingEdit && (
                <p role="status" className="text-sm text-muted-foreground">
                  <Trans>请先应用或重置选区，再继续。</Trans>
                </p>
              )}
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
                  !stagedAudio ||
                  !confirmed ||
                  silent ||
                  pendingEdit ||
                  recording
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
                <Trans>继续试听与保存</Trans>
              </Button>
            </>
          )}
        </>
      )}
    </>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AudioSeekBar } from "@/components/audio-seek-bar";
import {
  ElapsedTime,
  StudioDetails,
  useStudioStage,
} from "@/components/generation-details";
import { LoaderCircleIcon } from "@/components/icons";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useCloneRecommendation } from "@/hooks/use-clone-recommendation";
import {
  commands,
  type JobState,
  type StudioJob_Serialize,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { findModel, modelId } from "@/lib/models";
import { referenceLimit, supportsReference } from "@/lib/reference-duration";
import { auditionDevice } from "@/lib/voice-assignment";
import { AuditionIcon } from "./audition-icon";
import { AuditionModelSelect } from "./audition-model-select";
import { AuditionText } from "./audition-text";
import {
  type AuditionSession,
  changedAuditionModel,
} from "./clone-audition-analytics";
import {
  auditionInput,
  recordClonePlayback,
  runCloneAudition,
} from "./clone-audition-job";
import { type ListenRow, reviewed } from "./listen-batch";
import { useVoicePlayer } from "./voice-player";

type Props = {
  initialModel?: string;
  row: ListenRow;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onChange: () => void;
};
type Reservation = { id: number; current: () => boolean } | null;

export function CloneAudition(props: Props) {
  const { id, revision } = props.row.clip;
  return (
    <AuditionForm
      key={`${id}:${revision}`}
      initialModel={props.initialModel}
      row={props.row}
      disabled={props.disabled}
      onBusy={props.onBusy}
      onChange={props.onChange}
    />
  );
}

function AuditionForm({
  initialModel,
  row,
  disabled,
  onBusy,
  onChange,
}: Props) {
  const { t } = useLingui();
  const id = useId();
  const { clip } = row;
  const ready = reviewed(clip);
  const preview = ready && !row.previewStale ? clip.preview : null;
  const [session] = useWorkspaceState<AuditionSession>(
    "voice-studio",
    "listen-handoff",
    null,
  );
  const sample = t`雨停了，我们沿着河边慢慢走回家吧。`;
  const text = row.auditionText ?? preview?.request.text ?? sample;
  const choice = row.auditionModel ?? initialModel ?? "";
  const duration = clip.selected.duration;
  const catalog = useCloneRecommendation(duration);
  const models = catalog.entries.filter(
    (item) => item.capabilities.reference_cloning,
  );
  const available = models.filter((item) => auditionDevice(item));
  const recommended = findModel(available, catalog.recommended);
  const selected = choice ? findModel(models, choice) : recommended;
  const limit = selected
    ? referenceLimit(selected)
    : Math.max(...available.map((item) => referenceLimit(item) ?? 60));
  const [runningJob, setRunningJob] = useState<StudioJob_Serialize>();
  const stage = useStudioStage(runningJob);
  const [phase, setPhase] = useState<JobState | "preparing" | "capacity">();
  const task = useRef<AbortController | null>(null);
  const activeRow = useRef(row);
  const player = useVoicePlayer();
  const autoplay = useRef<Reservation>(null);
  const running =
    phase === "preparing" ||
    phase === "Queued" ||
    phase === "Running" ||
    phase === "Cancelling";
  const locked = disabled || running;
  const canStart =
    !locked &&
    !catalog.loading &&
    !catalog.error &&
    !!selected &&
    !!auditionInput(row, selected, text);
  useLayoutEffect(() => {
    // An editor revision can replace the row without changing the take ID.
    if (activeRow.current !== row) {
      task.current?.abort();
      autoplay.current = null;
      activeRow.current = row;
    }
  }, [row]);
  useLayoutEffect(
    () => () => {
      task.current?.abort();
      task.current = null;
      autoplay.current = null;
    },
    [],
  );

  async function generate() {
    if (!canStart || !selected || task.current) return;
    const request = new AbortController();
    task.current = request;
    onBusy(true);
    setRunningJob(undefined);
    setPhase("preparing");
    try {
      await player.stop();
      if (request.signal.aborted) {
        if (task.current === request) setPhase("Cancelled");
        return;
      }
      const current = player.reservePlayback();
      const job = await runCloneAudition(
        commands,
        row,
        selected,
        text,
        request.signal,
        (state, job) => {
          setPhase(state);
          setRunningJob(job);
        },
        session,
        text.trim() === clip.transcript.trim()
          ? "same"
          : text.trim() === sample
            ? "narration"
            : "custom",
      );
      if (task.current !== request) return;
      if (job) autoplay.current = { id: job.id, current };
      setPhase(job ? undefined : "Cancelled");
    } catch (error) {
      if (task.current === request)
        setPhase(
          request.signal.aborted
            ? "Cancelled"
            : error === "candidate budget exceeded; discard a candidate first"
              ? "capacity"
              : "Failed",
        );
    } finally {
      if (task.current === request) {
        task.current = null;
        onChange();
      }
      onBusy(false);
    }
  }

  let hint: string | undefined;
  if (catalog.error) hint = t`无法读取克隆模型。仍可保存已核对的参考。`;
  else if (catalog.loading) hint = t`正在检查克隆模型…`;
  else if (!available.length)
    hint = t`暂无可用的克隆模型。仍可保存已核对的参考。`;
  else if (selected && !auditionDevice(selected))
    hint = t`所选模型没有可用的试听设备。`;
  else if (duration == null) hint = t`无法读取参考时长，请重新选择录音。`;
  else if (
    limit &&
    !(selected ? [selected] : available).some((item) =>
      supportsReference(item, duration),
    )
  )
    hint = t`当前模型需要 1 至 ${limit} 秒的参考，请改选片段或重录。`;
  else if (!selected && !choice && catalog.failed)
    hint = t`无法推荐试听模型，请手动选择。`;
  else if (!selected && (choice || !catalog.pending))
    hint = t`请选择可用的克隆模型。`;

  return (
    <section
      className="grid min-w-0 gap-2"
      aria-label={t`克隆试听`}
      data-testid="clone-audition"
    >
      <div className="grid min-w-0 gap-1.5">
        <FieldLabel htmlFor={`${id}-model`}>
          <Trans>试听模型</Trans>
        </FieldLabel>
        <AuditionModelSelect
          id={`${id}-model`}
          label={t`试听模型`}
          value={choice || (selected ? modelId(selected) : null)}
          recommended={catalog.recommended}
          models={models}
          placeholder={catalog.pending ? t`正在检查克隆模型…` : t`选择模型`}
          disabled={locked || catalog.loading || !!catalog.error}
          onChange={(model) => {
            changedAuditionModel(
              session,
              row,
              selected,
              findModel(models, model),
            );
            row.auditionModel = model;
            onChange();
          }}
        />
        {selected && auditionDevice(selected) && !catalog.error && (
          <InlineModelPrompt
            key={modelId(selected)}
            entry={selected}
            onReady={catalog.refresh}
            description={
              <Trans>准备模型后可试听，也可以直接保存已核对的参考。</Trans>
            }
          />
        )}
      </div>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={id}>
            <Trans>试听新句</Trans>
          </FieldLabel>
          <span className="text-xs text-muted-foreground tabular-nums">
            {[...text].length}/500
          </span>
        </div>
        <Textarea
          id={id}
          rows={2}
          className="min-h-14 text-sm"
          disabled={locked}
          value={text}
          onChange={(event) => {
            row.auditionText = [...event.target.value].slice(0, 500).join("");
            onChange();
          }}
        />
      </div>
      {hint && (
        <div className="flex flex-wrap items-center gap-1 text-xs leading-5 wrap-anywhere text-muted-foreground">
          <p role="status">{hint}</p>
          {catalog.error && (
            <Button
              type="button"
              size="xs"
              variant="link"
              disabled={locked}
              onClick={catalog.retry}
            >
              <Trans>重试</Trans>
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {running ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={phase === "Cancelling"}
              onClick={() => {
                task.current?.abort();
                setPhase("Cancelling");
              }}
            >
              <Trans>取消试听</Trans>
            </Button>
            <span
              role="status"
              className="flex items-center gap-1 text-xs text-muted-foreground"
            >
              <LoaderCircleIcon
                aria-hidden
                className="size-3.5 motion-safe:animate-spin"
              />
              {phase === "preparing"
                ? t`正在准备试听…`
                : phase === "Queued"
                  ? t`等待合成`
                  : phase === "Cancelling"
                    ? t`正在取消…`
                    : runningJob
                      ? stage
                      : t`正在合成…`}{" "}
              {runningJob && <ElapsedTime start={runningJob.started_at} />}
            </span>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canStart}
            onClick={generate}
          >
            <Trans>试听克隆</Trans>
          </Button>
        )}
        {phase === "Cancelled" && (
          <span role="status" className="text-xs text-muted-foreground">
            <Trans>已取消试听</Trans>
          </span>
        )}
        {(phase === "Failed" || phase === "capacity") && (
          <p role="alert" className="text-xs text-destructive">
            {phase === "capacity"
              ? t`试听候选已满。请移除不需要的候选后重试。`
              : t`合成失败，请检查模型和录音后重试。`}
          </p>
        )}
      </div>
      {!running && preview?.state === "Succeeded" && preview.audio && (
        <Result
          key={preview.id}
          row={row}
          session={session}
          job={preview}
          audio={preview.audio}
          onChange={onChange}
          onBusy={onBusy}
          disabled={disabled}
          autoplay={autoplay}
          modelName={
            preview.request.kind === "audition"
              ? (findModel(catalog.entries, modelId(preview.request))?.name ??
                preview.request.model)
              : ""
          }
          text={text}
        />
      )}
    </section>
  );
}

function Result({
  session,
  row,
  job,
  audio,
  text,
  modelName,
  autoplay,
  disabled,
  onChange,
  onBusy,
}: Props & {
  session: AuditionSession;
  job: StudioJob_Serialize;
  audio: string;
  text: string;
  modelName: string;
  autoplay: RefObject<Reservation>;
}) {
  const { t } = useLingui();
  const owner = useId();
  const {
    inlineOwner,
    activeId,
    playingId,
    loadingId,
    inlineError,
    toggleInline,
    stopInline,
    audio: playback,
  } = useVoicePlayer();
  const active = inlineOwner === owner && activeId === audio;
  const recording = active && !inlineError ? playback : undefined;
  const mounted = useRef(false);
  const registering = useRef(false);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const label = t`合成结果`;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopInline(owner);
    };
  }, [owner, stopInline]);
  useLayoutEffect(() => {
    // A save or clip edit must also invalidate an in-flight playback lease.
    // Keep the lease during the playing receipt's own busy interval.
    if (disabled && !registering.current) stopInline(owner);
  }, [disabled, owner, stopInline]);

  async function started() {
    if (!mounted.current || registering.current || row.clip.played) return;
    registering.current = true;
    onBusy(true);
    try {
      if (
        await recordClonePlayback(
          commands,
          row,
          job,
          () => mounted.current,
          session,
        )
      ) {
        setFailed(false);
        onChange();
      }
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      registering.current = false;
      onBusy(false);
    }
  }

  function toggle() {
    void toggleInline(owner, audio, label, started);
  }
  useEffect(() => {
    const pending = autoplay.current;
    if (disabled || !pending || pending.id !== job.id) return;
    // Strict Mode can immediately tear down a newly mounted player. Consume
    // the one-shot playback reservation only after that cleanup has run.
    let current = true;
    queueMicrotask(() => {
      if (!current || pending !== autoplay.current) return;
      autoplay.current = null;
      if (pending.current()) toggle();
    });
    return () => {
      current = false;
    };
  });
  useEffect(() => {
    if (!recording) return;
    const { media } = recording;
    const sync = () => setTime(media.currentTime);
    sync();
    media.addEventListener("timeupdate", sync);
    return () => media.removeEventListener("timeupdate", sync);
  }, [recording]);

  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          data-static-press=""
          size="sm"
          variant="outline"
          aria-pressed={active && playingId === audio}
          disabled={disabled || (active && loadingId === audio)}
          onClick={toggle}
        >
          <AuditionIcon
            playing={active && playingId === audio}
            loading={active && loadingId === audio}
            retry={active && inlineError}
          />
          {label}
        </Button>
        <span
          role="status"
          className="text-xs wrap-anywhere text-muted-foreground"
        >
          {modelName} ·{" "}
          {row.clip.played ? t`已播放合成结果` : t`已合成，尚未播放`}
        </span>
        <StudioDetails job={job} modelName={modelName} />
      </div>
      {recording && (
        <div className="flex min-w-0 items-center gap-2">
          <AudioSeekBar
            inline
            time={time}
            duration={recording.waveform.duration}
            disabled={disabled}
            onSeek={(seconds) => {
              recording.media.currentTime = seconds;
            }}
          />
        </div>
      )}
      {job.request.text !== text && <AuditionText text={job.request.text} />}
      {(failed || (active && inlineError)) && (
        <p role="alert" className="text-xs text-destructive">
          {active && inlineError
            ? t`播放失败，请重试。`
            : t`试听播放未能登记。请再次播放合成结果。`}
        </p>
      )}
    </div>
  );
}

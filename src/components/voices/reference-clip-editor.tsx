import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Disclosure } from "@/components/disclosure";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  type ClipReport,
  commands,
  type StagedReferenceAudio,
} from "@/lib/bindings";
import {
  type CloneAnalyticsEvents,
  durationBucket,
} from "@/lib/clone-analytics";
import { captureAnalyticsEvent, currentCloneEpoch } from "@/lib/telemetry";
import { useVoicePlayer } from "./voice-player";

export function ReferenceClipEditor({
  audio,
  disabled,
  onEdit,
  onOffered,
  onPendingChange,
  onQuality,
  source,
  checkedAudio,
  setCheckedAudio,
}: {
  audio: string;
  disabled: boolean;
  onEdit: (
    clip: StagedReferenceAudio,
    changes: import("@/lib/clone-preview").ClipChanges,
  ) => void;
  onOffered: () => void;
  onPendingChange: (pending: boolean) => void;
  onQuality: (
    fields: Omit<
      CloneAnalyticsEvents["voice_reference_quality_checked"],
      "source_kind"
    >,
  ) => void;
  source: CloneAnalyticsEvents["voice_reference_quality_checked"]["source_kind"];
  checkedAudio: string;
  setCheckedAudio: (audio: string) => void;
}) {
  const { t } = useLingui();
  const [report, setReport] = useState<ClipReport | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [zoom, setZoom] = useState(false);
  const [detail, setDetail] = useState<{
    range: [number, number];
    peaks: number[] | null;
  } | null>(null);
  useEffect(() => {
    if (!zoom || range[1] <= range[0]) return;
    let active = true;
    const timer = setTimeout(() => {
      void commands
        .voiceSelectionPeaks(audio, range[0], range[1])
        .then((values) => {
          if (active) setDetail({ range, peaks: values.map((v) => v ?? 0) });
        })
        .catch(() => {
          if (active) setDetail({ range, peaks: null });
        });
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [audio, range, zoom]);
  const [normalize, setNormalize] = useState(false);
  const [dc, setDc] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [method, setMethod] = useState<"manual" | "silence" | "recommended">(
    "manual",
  );
  const player = useVoicePlayer();
  const [loop, setLoop] = useState(false);
  const { stopInline } = player;
  const owner = `clip-${audio}`;
  const media = player.inlineOwner === owner ? player.audio?.media : undefined;
  useEffect(() => {
    if (!media) return;
    media.loop = loop;
    return () => {
      media.loop = false;
    };
  }, [media, loop]);
  const reportCheck = useEffectEvent((r: ClipReport, epoch: number | null) => {
    const fields: Omit<
      CloneAnalyticsEvents["voice_reference_quality_checked"],
      "source_kind"
    > = {
      quality:
        r.active_frames === 0
          ? "retake"
          : r.quiet || r.clipped || r.noisy
            ? "review"
            : r.noisy == null
              ? "unknown"
              : "good",
      duration_bucket: durationBucket(r.frames / r.rate),
      silent: r.active_frames === 0,
      quiet: r.quiet,
      clipped: r.clipped,
      noisy: r.noisy ?? null,
      music: null,
      multiple_speakers: null,
    };
    onQuality(fields);
    if (r.active_frames > 0 && r.suggestions.length > 0) onOffered();
    if (checkedAudio !== audio) {
      setCheckedAudio(audio);
      if (epoch === null || epoch !== currentCloneEpoch()) return;
      captureAnalyticsEvent("voice_reference_quality_checked", {
        source_kind: source,
        ...fields,
      });
    }
  });
  const alive = useRef(true);
  const temporary = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    const epoch = currentCloneEpoch();
    let current = true;
    void Promise.all([
      commands.inspectVoiceClip(audio),
      commands.voiceAudioWaveform(audio),
    ])
      .then(([r, w]) => {
        if (!current) return;
        setReport(r);
        setRange([0, r.frames]);
        setPeaks((w.peaks[0] ?? []).map((v) => v ?? 0));
        reportCheck(r, epoch);
      })
      .catch(() => {
        if (current) setError(t`无法读取波形，请重新选择录音。`);
      });
    return () => {
      stopInline(owner);
      alive.current = false;
      current = false;
      if (temporary.current)
        void commands
          .discardVoiceReferenceAudio(temporary.current)
          .catch(() => {});
    };
  }, [audio, owner, stopInline, t]);
  const changed =
    !!report &&
    (dc || normalize || range[0] !== 0 || range[1] !== report.frames);
  useEffect(() => {
    onPendingChange(changed || working);
  }, [changed, working, onPendingChange]);

  if (!report)
    return error ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">
        <Trans>正在检查录音…</Trans>
      </p>
    );
  const { rate, frames, active_frames: active, quiet, clipped, noisy } = report;
  const [start, end] = range;
  const blocked = working || disabled;
  const previewing = player.inlineOwner === owner && !!player.playingId;
  const selectRange = (
    next: [number, number],
    method: "manual" | "silence" | "recommended",
  ) => {
    stopInline(owner);
    setMethod(method);
    setRange(next);
  };
  const edit = async (preview: boolean) => {
    if (blocked) return;
    if (preview && player.inlineOwner === owner && player.playingId) {
      stopInline(owner);
      return;
    }
    const began = performance.now();
    const epoch = currentCloneEpoch();
    const reporting = () => epoch !== null && currentCloneEpoch() === epoch;
    const result = (outcome: "success" | "failed" | "cancelled") => {
      if (!reporting()) return;
      const emit = (operation: "trim" | "dc" | "normalize") =>
        captureAnalyticsEvent("voice_reference_processing_result", {
          operation,
          action: preview ? "preview" : "apply",
          outcome,
          elapsed_ms: Math.min(3600000, Math.round(performance.now() - began)),
        });
      if (start !== 0 || end !== frames || (!dc && !normalize)) emit("trim");
      if (dc) emit("dc");
      if (normalize) emit("normalize");
    };
    setWorking(true);
    setError("");
    try {
      await player.stop();
      if (temporary.current) {
        await commands.discardVoiceReferenceAudio(temporary.current);
        temporary.current = null;
      }
      if (!alive.current) {
        result("cancelled");
        return;
      }
      const clip = await commands.editVoiceClip(audio, {
        start,
        end,
        normalize,
        remove_dc: dc,
      });
      if (!alive.current) {
        result("cancelled");
        void commands.discardVoiceReferenceAudio(clip.audio).catch(() => {});
        return;
      }
      if (preview) {
        temporary.current = clip.audio;
        await player.toggleInline(owner, clip.audio, t`试听选区`);
      } else {
        if (reporting() && (start !== 0 || end !== frames))
          captureAnalyticsEvent("voice_reference_trimmed", {
            method,
            duration_bucket: durationBucket((end - start) / rate),
          });
        onEdit(clip, {
          trim: start !== 0 || end !== frames,
          dc,
          normalize,
          recommended:
            method === "recommended" && (start !== 0 || end !== frames),
        });
      }
      result("success");
    } catch {
      result(alive.current ? "failed" : "cancelled");
      if (!alive.current) return;
      setError(t`选区处理失败，请检查是否包含声音或缩短选区。`);
    } finally {
      setWorking(false);
    }
  };
  const length = ((end - start) / rate).toFixed(2);
  const left = zoom ? start : 0;
  const right = zoom ? end : frames;
  const magnified = zoom && detail?.range === range ? detail.peaks : undefined;
  const path = (magnified ?? peaks)
    .map((level, i) => {
      const x = magnified
        ? ((i + 0.5) / magnified.length) * 1000
        : ((((i + 0.5) * frames) / peaks.length - left) / (right - left)) *
          1000;
      if (x < 0 || x > 1000) return "";
      const y = Math.max(1, level * 39);
      return (
        "M" +
        x.toFixed(1) +
        " " +
        (40 - y).toFixed(1) +
        "v" +
        (2 * y).toFixed(1)
      );
    })
    .join("");
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">
          {active === 0
            ? t`未检测到有效声音`
            : clipped || quiet || noisy
              ? t`建议检查录音`
              : noisy == null
                ? t`背景声无法判断，请回听确认。`
                : t`基础检查通过`}
        </span>
        <span className="text-muted-foreground">
          <Trans>有声部分约 {(active / rate).toFixed(1)} 秒</Trans>
        </span>
        {clipped && <Trans>可能失真，请降低输入音量。</Trans>}
        {quiet && active > 0 && <Trans>音量偏低，可试听音量标准化效果。</Trans>}
        {noisy && <Trans>背景声可能偏强，请回听。</Trans>}
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {active > 0 && report.suggestions.length === 1 && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={blocked}
            aria-pressed={method === "recommended"}
            onClick={() => selectRange(report.suggestions[0], "recommended")}
          >
            <Trans>推荐片段</Trans>
          </Button>
        )}
        {changed && (
          <>
            <span className="text-xs tabular-nums">
              <Trans>选中 {length} 秒</Trans>
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={blocked}
              onClick={() => {
                selectRange([0, frames], "manual");
                setDc(false);
                setNormalize(false);
                setZoom(false);
              }}
            >
              <Trans>重置选区</Trans>
            </Button>
          </>
        )}
      </div>
      {active > 0 && report.suggestions.length > 1 && (
        <FieldSet
          aria-label={t`推荐片段`}
          className="flex-row flex-wrap items-center gap-1.5 text-xs"
        >
          <span className="mr-1 text-muted-foreground">
            <Trans>推荐片段</Trans>
          </span>
          {report.suggestions.map(([from, to]) => {
            const chosen =
              method === "recommended" && start === from && end === to;
            const a = (from / rate).toFixed(1);
            const b = (to / rate).toFixed(1);
            return (
              <Button
                key={from}
                type="button"
                size="xs"
                className="tabular-nums"
                variant={chosen ? "secondary" : "outline"}
                aria-pressed={chosen}
                disabled={blocked}
                onClick={() => selectRange([from, to], "recommended")}
              >
                <Trans>
                  {a}–{b} 秒
                </Trans>
              </Button>
            );
          })}
        </FieldSet>
      )}
      {active > 0 && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="clip-suggestion-hint"
        >
          {report.suggestions.length === 0 ? (
            <Trans>没有更合适的片段，可保留全段或手动选择。</Trans>
          ) : (
            <Trans>请回听确认片段中只有同一人说话。</Trans>
          )}
        </p>
      )}
      <Disclosure title={<Trans>精细剪辑与音量</Trans>}>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              variant="ghost"
              type="button"
              onClick={() => setZoom(!zoom)}
            >
              {zoom ? t`查看全段` : t`放大选区`}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={blocked}
              onClick={() => {
                selectRange(report.trim, "silence");
              }}
            >
              <Trans>去首尾静音</Trans>
            </Button>
          </div>{" "}
          {magnified === null && (
            <span role="alert" className="text-xs text-muted-foreground">
              <Trans>细节波形读取失败，暂时显示概览。</Trans>
            </span>
          )}
          <svg
            data-resolution={magnified ? "selection" : "overview"}
            viewBox="0 0 1000 80"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="h-14 w-full rounded-sm bg-muted text-primary"
          >
            <rect
              x={((start - left) / (right - left)) * 1000}
              y="0"
              width={((end - start) / (right - left)) * 1000}
              height="80"
              fill="currentColor"
              opacity=".14"
            />
            <path d={path} stroke="currentColor" strokeWidth="1.3" />
          </svg>
          {[start, end].map((value, i) => {
            const title = i === 0 ? t`起点` : t`终点`;
            const change = (v: number) => {
              if (!Number.isFinite(v)) return;
              const frame = Math.round(v);
              if (i === 0)
                selectRange(
                  [Math.max(0, Math.min(frame, end - 1)), end],
                  "manual",
                );
              else
                selectRange(
                  [start, Math.min(frames, Math.max(frame, start + 1))],
                  "manual",
                );
            };
            return (
              <div key={title} className="flex items-center gap-2 text-xs">
                <span>{title}</span>
                <Input
                  aria-label={title}
                  className="min-w-12 flex-1 accent-primary"
                  type="range"
                  disabled={blocked}
                  min={i === 0 ? 0 : start + 1}
                  max={i === 0 ? end - 1 : frames}
                  value={value}
                  onChange={(e) => change(e.target.valueAsNumber)}
                />
                <Input
                  type="number"
                  className="h-7 w-24 tabular-nums"
                  aria-label={t`${title}（秒）`}
                  disabled={blocked}
                  step="0.01"
                  min={0}
                  max={frames / rate}
                  key={value}
                  defaultValue={(value / rate).toFixed(3)}
                  onBlur={(e) => {
                    const input = e.currentTarget;
                    if (input.value === input.defaultValue) return;
                    change(input.valueAsNumber * rate);
                    input.value = input.defaultValue;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>
            );
          })}
          <div className="flex flex-wrap gap-3 text-xs">
            <FieldLabel
              htmlFor="voice-clip-normalize"
              className="flex items-center gap-1.5"
            >
              <Checkbox
                id="voice-clip-normalize"
                disabled={blocked}
                checked={normalize}
                onCheckedChange={(checked) => {
                  stopInline(owner);
                  setNormalize(checked);
                }}
              />
              <Trans>音量标准化</Trans>
            </FieldLabel>
            <FieldLabel
              htmlFor="voice-clip-dc"
              className="flex items-center gap-1.5"
            >
              <Checkbox
                id="voice-clip-dc"
                disabled={blocked}
                checked={dc}
                onCheckedChange={(checked) => {
                  stopInline(owner);
                  setDc(checked);
                }}
              />
              <Trans>去直流偏移</Trans>
            </FieldLabel>
            <FieldLabel
              htmlFor="voice-clip-loop"
              className="flex items-center gap-1.5"
            >
              <Checkbox
                id="voice-clip-loop"
                disabled={blocked}
                checked={loop}
                onCheckedChange={setLoop}
              />
              <Trans>循环试听</Trans>
            </FieldLabel>
          </div>
        </div>
      </Disclosure>
      {(changed || loop || previewing) && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={blocked || active === 0}
            onClick={() => void edit(true)}
          >
            {previewing ? t`停止试听` : t`试听选区`}
          </Button>
          {changed && (
            <Button
              type="button"
              size="xs"
              disabled={blocked || active === 0}
              onClick={() => void edit(false)}
            >
              <Trans>应用到参考录音</Trans>
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

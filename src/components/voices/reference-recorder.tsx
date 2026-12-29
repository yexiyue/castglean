import { Trans, useLingui } from "@lingui/react/macro";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  commands,
  type RecordingStatus,
  type StagedReferenceAudio,
} from "@/lib/bindings";
import { pauseChapterPlayback } from "@/lib/chapter-playback";
import { durationBucket } from "@/lib/clone-analytics";
import { reportFrontendFault } from "@/lib/frontend-log";
import {
  currentCloneEpoch,
  type FrontendAnalyticsEvents,
  captureAnalyticsEvent as track,
} from "@/lib/telemetry";
import { useVoicePlayer } from "./voice-player";

function recordingEvent<
  K extends keyof FrontendAnalyticsEvents & `voice_recording_${string}`,
>(epoch: number | null, event: K, properties: FrontendAnalyticsEvents[K]) {
  if (epoch !== null && epoch === currentCloneEpoch()) track(event, properties);
}

const kinds = [
  "natural",
  "narration",
  "dialogue",
  "emotion",
  "custom",
] as const;
type Script = (typeof kinds)[number];
type Phase = "idle" | "countdown" | "opening" | "live" | "stopping";
export function ReferenceRecorder({
  onClose,
  onRecorded,
  onBusy,
}: {
  onClose: () => void;
  onRecorded: (audio: StagedReferenceAudio, text: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const scripts = {
    natural: {
      label: t`自然朗读`,
      text: t`推开窗，清晨的阳光正好落在桌上。我翻开昨天没读完的书，慢慢读了起来。`,
    },
    narration: {
      label: t`小说旁白`,
      text: t`天色渐暗，山脚下的灯一盏接一盏亮了起来。远处的钟声越过河面，惊起几只水鸟。`,
    },
    dialogue: {
      label: t`日常对白`,
      text: t`你怎么这么早就来了？我还以为今天要等上好一会儿呢。快进来，茶刚刚泡好。`,
    },
    emotion: {
      label: t`情感表达`,
      text: t`他停下脚步，回头望了一眼，轻声说道，原来你一直都在这里。我终于找到你了。`,
    },
    custom: { label: t`自定义`, text: "" },
  };
  const [kind, setKind] = useState<Script>("natural");
  const [text, setText] = useState(scripts.natural.text);
  const [device, setDevice] = useState("");
  const [devices, setDevices] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [count, setCount] = useState(3);
  const [meter, setMeter] = useState<RecordingStatus | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [error, setError] = useState("");
  const id = useRef<string | null>(null);
  const generation = useRef(0);
  const started = useRef(false);
  const epoch = useRef<number | null>(null);
  const seconds = useRef<number | undefined>(undefined);
  const player = useVoicePlayer();
  const label = useId();
  const busy = phase !== "idle";
  const unlock = useRef<null | (() => void)>(null);
  useBlocker({
    enableBeforeUnload: false,
    shouldBlockFn: ({ current, next }) => {
      if (!busy || current.pathname === next.pathname) return false;
      setError(t`请先结束或放弃录音，再离开此页。`);
      return true;
    },
  });
  const finish = async (keep: boolean, reason?: "interrupted" | "device") => {
    const token = id.current;
    const consent = epoch.current;
    id.current = null;
    const seq = ++generation.current;
    setPhase("stopping");
    try {
      if (!token) return;
      const result = await commands.endVoiceRecording(token, keep);
      if (seq !== generation.current) {
        if (result)
          void commands
            .discardVoiceReferenceAudio(result.audio)
            .catch(() => {});
        return;
      }
      if (result) onRecorded(result, text);
      recordingEvent(consent, "voice_recording_completed", {
        outcome: reason ? "failed" : result ? "success" : "cancelled",
        reason,
        duration_bucket: durationBucket(result?.duration ?? seconds.current),
      });
    } catch (reason) {
      if (seq !== generation.current) return;
      recordingEvent(consent, "voice_recording_completed", {
        outcome: "failed",
        duration_bucket: "unknown",
        reason: reason === "input_silent" ? "silent" : "other",
      });
      setError(
        reason === "input_silent"
          ? t`没有录到声音，请检查输入设备后重录。`
          : t`未能保存录音，请重新录制。`,
      );
    } finally {
      if (generation.current === seq) {
        unlock.current?.();
        unlock.current = null;
        setPhase("idle");
        onBusy(false);
      }
    }
  };
  const releaseBusy = useEffectEvent(() => onBusy(false));
  useEffect(() => {
    let active = true;
    void commands
      .voiceInputDevices()
      .then((list) => {
        if (active) setDevices(list);
      })
      .catch(() => {
        if (active) setDevices([]);
      });
    const release = () => {
      active = false;
      unlock.current?.();
      unlock.current = null;
      generation.current++;
      const token = id.current;
      id.current = null;
      if (token) {
        void commands.endVoiceRecording(token, false).catch(() => {});
        recordingEvent(epoch.current, "voice_recording_completed", {
          outcome: "cancelled",
          duration_bucket: "unknown",
        });
      }
    };
    const close = () => {
      if (!unlock.current) return;
      release();
      setPhase("idle");
      releaseBusy();
    };
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      release();
    };
  }, []);
  const begin = async () => {
    if (busy || unlock.current) return;
    const seq = ++generation.current;
    const consent = currentCloneEpoch();
    epoch.current = consent;
    seconds.current = undefined;
    unlock.current = player.suspendForRecording();
    setPhase("countdown");
    onBusy(true);
    setError("");
    setMeter(null);
    setLevels([]);
    try {
      await player.stop();
      if (seq !== generation.current) return;
      pauseChapterPlayback();
      for (let i = 3; i > 0; i--) {
        if (seq !== generation.current) return;
        setCount(i);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (seq !== generation.current) return;
      setPhase("opening");
      const token = await commands.startVoiceRecording(device || null);
      if (seq !== generation.current) {
        void commands.endVoiceRecording(token, false).catch(() => {});
        return;
      }
      id.current = token;
      setPhase("live");
      recordingEvent(consent, "voice_recording_permission_result", {
        status: "granted",
      });
      let received = false;
      const opened = performance.now();
      while (id.current === token) {
        const state = await commands.voiceRecordingStatus(token, null);
        if (id.current !== token) return;
        seconds.current = state.seconds ?? undefined;
        if (!received && (state.seconds ?? 0) > 0) {
          received = true;
          if (started.current)
            recordingEvent(consent, "voice_recording_restarted", {});
          started.current = true;
          recordingEvent(consent, "voice_recording_started", { script: kind });
        }
        if (!received && performance.now() - opened > 6000) {
          reportFrontendFault(
            "recording_error",
            new Error("recording_timeout"),
          );
          setError(t`未收到声音，请检查麦克风权限和输入设备。`);
          await finish(false, "device");
          return;
        }
        setMeter(state);
        if (!state.paused)
          setLevels((old) => [...old.slice(-55), state.peak ?? 0]);
        if (state.finished) {
          if (state.interrupted)
            reportFrontendFault(
              "recording_error",
              new Error("recording_interrupted"),
            );
          setError(
            state.interrupted
              ? t`设备已断开，请回听已录制的部分。`
              : t`录音已达到 60 秒上限，请回听或选取片段。`,
          );
          await finish(true, state.interrupted ? "interrupted" : undefined);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } catch {
      if (seq !== generation.current) return;
      if (!id.current)
        recordingEvent(consent, "voice_recording_permission_result", {
          status: "unavailable",
        });
      setError(
        t`无法使用麦克风，请检查权限、设备连接和占用情况，也可以改用文件。`,
      );
      await finish(false, "device");
    }
  };
  const pause = async () => {
    const token = id.current;
    if (!token) return;
    try {
      const next = await commands.voiceRecordingStatus(token, !meter?.paused);
      if (id.current === token) setMeter(next);
    } catch {
      if (id.current === token) await finish(false, "device");
    }
  };
  return (
    <section
      className="grid gap-3 rounded-lg border p-3"
      aria-label={t`麦克风录音`}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <NativeSelect
          aria-label={t`输入设备`}
          value={device}
          disabled={busy}
          onChange={(e) => setDevice(e.target.value)}
        >
          <option value="">
            <Trans>系统默认麦克风</Trans>
          </option>
          {Array.from(new Set(devices)).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={t`朗读文案`}
          value={kind}
          disabled={busy}
          onChange={(e) => {
            const next = e.target.value as Script;
            setKind(next);
            setText(scripts[next].text);
          }}
        >
          {kinds.map((key) => (
            <option key={key} value={key}>
              {scripts[key].label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Textarea
        id={label}
        aria-label={t`朗读内容`}
        disabled={busy}
        value={text}
        className="min-h-20 bg-background text-base leading-relaxed"
        onChange={(e) => {
          setText(e.target.value);
          setKind("custom");
        }}
      />
      <p className="text-xs text-muted-foreground">
        <Trans>
          请在安静的环境中自然朗读。最多录制 60 秒，使用 Qwen 时请选取 1 至 15
          秒。
        </Trans>
      </p>
      {busy && (
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="flex h-9 min-w-0 flex-1 items-center gap-0.5"
          >
            {levels.map((level, index) => (
              <span
                key={String(index + levels.length)}
                className="w-1 shrink rounded-sm bg-primary"
                style={{ height: `${Math.max(4, level * 100)}%` }}
              />
            ))}
          </div>
          {phase === "live" && (
            <meter
              className="w-16 shrink-0"
              aria-label={t`输入音量`}
              min={0}
              max={1}
              value={meter?.paused ? 0 : Math.min(1, meter?.peak ?? 0)}
            />
          )}
          <span className="text-sm tabular-nums">
            {phase === "countdown"
              ? count
              : phase === "opening"
                ? t`正在连接…`
                : phase === "stopping"
                  ? t`正在结束…`
                  : meter?.paused
                    ? t`已暂停`
                    : `${(meter?.seconds ?? 0).toFixed(1)} / 60 s`}
          </span>
        </div>
      )}
      {phase === "live" && (meter?.seconds ?? 0) >= 50 && (
        <p role="status" className="text-sm">
          <Trans>即将达到 60 秒上限，录音会自动结束。</Trans>
        </p>
      )}
      {phase === "live" &&
        meter &&
        (meter.seconds ?? 0) > 2 &&
        levels.length > 0 &&
        levels.slice(-20).every((value) => value < 0.004) && (
          <p role="status" className="text-sm">
            <Trans>声音很小，请检查麦克风或靠近一些。</Trans>
          </p>
        )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!busy ? (
          <>
            <Button type="button" size="sm" onClick={() => void begin()}>
              {started.current ? t`重新录制` : t`开始录音`}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              <Trans>关闭录音</Trans>
            </Button>
          </>
        ) : (
          <>
            {phase === "live" && (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={!meter?.seconds}
                  onClick={() => void finish(true)}
                >
                  <Trans>结束录音</Trans>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!meter?.seconds}
                  onClick={() => void pause()}
                >
                  {meter?.paused ? t`继续录音` : t`暂停录音`}
                </Button>
              </>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={phase === "stopping"}
              onClick={() => void finish(false)}
            >
              <Trans>放弃录音</Trans>
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

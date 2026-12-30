import { useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import type { Configuration } from "@/lib/bindings";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import { resumeListeningBatch } from "@/lib/listening-ahead";
import {
  reserveListeningRequest,
  acceptListeningRequest,
} from "@/lib/listening-batches";
import { startListeningRange } from "@/lib/listening-batch-start";
import {
  listeningFailure,
  listeningStage,
  listeningRecovery,
} from "@/lib/listening-status";
import { captureAnalyticsEvent } from "@/lib/telemetry";

type Options = {
  chapterId: string;
  audio: ChapterAudio;
  player: ChapterPlayerSession;
  configuration: Configuration | null;
  analysisReady: boolean;
  analyzing: boolean;
  enabled: boolean;
  chooseModel: () => void;
  prepareVoices: () => void;
  openConnection: () => void;
  openCasting: () => void;
  useNarrator: () => void;
  useCpu: () => void;
  parallelAnalysis?: () => void;
  analysisFailed: boolean;
  restoringModel: boolean;
  onPrepared: () => void;
  afterPauseExit: (action: () => void | Promise<void>) => Promise<boolean>;
};

/** One explicit single-chapter action for the result, book settings and playback bar. */
export function useChapterListening({
  chapterId,
  audio,
  player,
  configuration,
  analysisReady,
  analyzing,
  enabled,
  chooseModel,
  prepareVoices,
  openConnection,
  openCasting,
  useNarrator,
  useCpu,
  parallelAnalysis,
  analysisFailed,
  restoringModel,
  onPrepared,
  afterPauseExit,
}: Options) {
  const { t, i18n } = useLingui();
  const projectId = audio.projectId;
  const { batch, failed, refresh, prepared } = useListeningBatch(
    audio.desktop ? projectId : undefined,
  );
  const [submission, setSubmission] = useState<{
    key: string;
    status: "sending" | "busy" | "failed";
  }>();
  // A rejection describes the batch seen at submission. The assistant can
  // start a new one before the workbench even receives that rejection.
  const key = JSON.stringify([projectId, chapterId, batch?.id]);
  const pending = useRef(false);
  const state = submission?.key === key ? submission.status : undefined;
  const item =
    batch?.mode === "multi_role"
      ? batch.chapters.find((row) => row.chapterId === chapterId)
      : undefined;
  const single = batch?.total === 1 ? item : undefined;
  const running = batch?.status === "running";
  const inProgress =
    running && item && !["completed", "reused", "failed"].includes(item.stage);
  const preparing = state === "sending" || !!inProgress;
  const commit = useEffectEvent(onPrepared);
  useEffect(() => {
    if (prepared) commit();
  }, [prepared]);

  const current = audio.priorComplete ?? audio.status;
  const recording =
    current?.run.mode === "multi_role" &&
    current.run.adoption === "adopted" &&
    hasCompleteAudio(current);
  const target = player.state.target;
  const listening =
    player.state.active &&
    target?.projectId === projectId &&
    target.chapterId === chapterId &&
    target.mode === "multi_role";
  const error = !running && !recording ? single?.error : null;
  const recovery = listeningRecovery(error);
  const needsModel =
    !configuration &&
    !analysisReady &&
    !recording &&
    audio.mode === "multi_role";
  const disabled =
    !enabled ||
    (!listening &&
      !failed &&
      (running ||
        !!audio.active ||
        analyzing ||
        audio.starting ||
        state === "sending"));
  function issue() {
    if (state === "busy") return t`已有制作任务，请稍后重试`;
    if (state === "failed") return t`未能确认收听请求`;
    if (failed) return t`无法更新收听进度`;
    if (error) return listeningFailure(error, i18n);
    return null;
  }

  function recoveryHandler(
    action: NonNullable<ReturnType<typeof listeningRecovery>> | "narrator",
    apply: () => void,
  ) {
    return () => {
      captureAnalyticsEvent("listening_recovery_selected", { action });
      apply();
    };
  }

  function recoveryAction() {
    switch (recovery) {
      case "connection":
        return {
          label: t`服务连接`,
          action: recoveryHandler(recovery, openConnection),
        };
      case "model":
        return needsModel
          ? null
          : {
              label: t`选择模型`,
              action: recoveryHandler(recovery, chooseModel),
            };
      case "resources":
        return {
          label: t`查看模型中心`,
          action: recoveryHandler(recovery, prepareVoices),
        };
      case "casting":
        return {
          label: t`检查音色`,
          action: recoveryHandler(recovery, openCasting),
        };
      case "device":
        return audio.device === "cpu"
          ? null
          : { label: t`切换到 CPU`, action: recoveryHandler(recovery, useCpu) };
      default:
        return null;
    }
  }

  function actionLabel() {
    if (listening) return player.state.playing ? t`正在播放` : t`继续播放`;
    if (failed) return t`重读章节进度`;
    if (inProgress) return listeningStage(item, batch.status, i18n);
    if (preparing) return t`正在准备收听`;
    if (needsModel) return t`选择模型`;
    if (error || state) return t`重试收听`;
    if (recording) return t`播放多角色版`;
    return analysisReady ? t`自动配音并播放` : t`分析角色并播放`;
  }

  async function submit(entry: "chapter" | "assistant") {
    if (disabled || pending.current) return;
    if (listening) {
      if (!player.state.playing)
        (player.continuousControl?.toggle ?? player.toggle)();
      return;
    }
    if (failed) return refresh();
    if (needsModel) return chooseModel();
    pending.current = true;
    captureAnalyticsEvent("listening_chapter_selected", {
      entry,
      action: "play",
    });
    setSubmission({ key, status: "sending" });
    try {
      if (
        batch &&
        single &&
        error?.startsWith("analysis_") &&
        !analysisReady &&
        configuration
      ) {
        captureAnalyticsEvent("listening_recovery_selected", {
          action: "resume",
        });
        reserveListeningRequest(projectId, batch.id, true);
        await resumeListeningBatch(projectId, batch.id, configuration);
        acceptListeningRequest({ projectId, batchId: batch.id });
      } else
        await startListeningRange({
          projectId,
          firstChapterId: chapterId,
          configuration,
          target: { kind: "multi_role_chapter" },
        });
      await refresh();
      setSubmission(undefined);
    } catch (cause) {
      if (cause !== "cancelled")
        captureAnalyticsEvent("listening_playback_failed", {
          mode: "multi_role",
          batch: true,
          reason: "request",
          entry,
        });
      setSubmission({ key, status: cause === "busy" ? "busy" : "failed" });
    } finally {
      pending.current = false;
    }
  }
  return {
    label: actionLabel(),
    // Keep the action here when the transport belongs to another chapter.
    playbackInBar:
      listening ||
      (recording && !player.state.active && !failed && !preparing && !state),
    canStartListening:
      !listening &&
      !failed &&
      !inProgress &&
      !preparing &&
      !needsModel &&
      !error &&
      !state &&
      !recording,
    disabled: disabled || (listening && player.state.playing),
    preparing,
    running,
    issue: issue(),
    recovery: recoveryAction(),
    quickNarrator:
      !recording && !running && (needsModel || error?.startsWith("analysis_"))
        ? recoveryHandler("narrator", useNarrator)
        : undefined,
    preparationKey: batch?.id,
    modelKey: restoringModel ? undefined : JSON.stringify(configuration),
    prepareSpeech:
      enabled &&
      (!needsModel || restoringModel) &&
      !recording &&
      !running &&
      !listening &&
      !failed &&
      (!error || recovery === "resources"),
    parallelAnalysis:
      !analysisReady && !analyzing && configuration
        ? parallelAnalysis
        : undefined,
    analysisFailed,
    analyzing,
    analysisReady,
    settingsSaveFailed: !!single && !!batch?.settingsSaveFailed,
    start: () => {
      void afterPauseExit(() => submit("chapter"));
    },
    startFromAssistant: () => {
      void afterPauseExit(() => submit("assistant"));
    },
  };
}

export type ChapterListening = ReturnType<typeof useChapterListening>;

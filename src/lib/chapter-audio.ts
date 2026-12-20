import type {
  ChapterAudioBlocker_Serialize as ChapterAudioBlocker,
  ChapterAudioModel,
  ChapterAudioRunView_Serialize as ChapterAudioRunView,
  ChapterAudioStatusView_Serialize as ChapterAudioStatusView,
  Segment,
  VoiceRef,
} from "@/lib/bindings";

export function blockerRepair(kind: ChapterAudioBlocker["kind"]) {
  switch (kind) {
    case "unassigned_attribution":
    case "unknown_attribution":
    case "ambiguous_attribution":
      return "attribution";
    case "missing_binding":
    case "voice_missing":
    case "voice_not_preset":
      return "voice";
    case "no_analysis":
    case "analysis_invalid":
      return "analysis";
    case "resource_not_ready":
      return "models";
  }
}

/** 宿主仍可能对其执行或取消的任务状态。 */
export function chapterAudioActive(status: ChapterAudioRunView["status"]) {
  return status === "queued" || status === "running" || status === "cancelling";
}

export function frozenNarratorVoice(
  units: ChapterAudioStatusView["units"],
): VoiceRef | null {
  const unit = units.find((item) => item.status !== "empty");
  if (!unit?.model || !unit.voice) return null;
  const { backend, model } = unit.model;
  return { kind: "preset", backend, model, voice: unit.voice };
}

export function hasCompleteAudio(status: ChapterAudioStatusView): boolean {
  return (
    status.run.status === "succeeded" &&
    status.units.some((unit) => !!unit.mediaId) &&
    status.units.every((unit) => unit.status === "empty" || !!unit.mediaId)
  );
}

/** 首次定位前用已生成片段预览时长；开始播放后以宿主冻结的媒体计划为准。 */
export function playablePreview(status: ChapterAudioStatusView | null) {
  if (!status) return null;
  const { units } = status;
  const first = units.findIndex(
    (unit) => unit.status === "done" && unit.mediaId,
  );
  if (first < 0) return null;
  const pauses = new Map(
    status.arrangement.pauses.map((pause) => [
      pause.afterIndex,
      pause.durationMs,
    ]),
  );
  let durationMs = 0;
  for (let i = first; i < units.length; i++) {
    const unit = units[i];
    if (unit.status === "empty") continue;
    if (unit.status !== "done" || !unit.mediaId || unit.durationMs == null)
      break;
    durationMs += unit.durationMs + (pauses.get(unit.index) ?? 0);
  }
  const chapterClock =
    first === units.findIndex((unit) => unit.status !== "empty");
  return {
    index: units[first].index,
    duration: durationMs / 1000,
    chapterClock,
  };
}

/** 重录完成、等待用户决定的版本；其他状态返回 null。 */
export function pendingVersion(
  status: ChapterAudioStatusView | null,
): ChapterAudioStatusView | null {
  return status?.run.status === "succeeded" && status.run.adoption === "pending"
    ? status
    : null;
}

/**
 * 派生任务只统计实际需要处理的单元：沿用的音频在建立时即为已定，
 * 不进入进度，否则任务一开始就显示接近完成。
 */
export function derivedProgress(run: ChapterAudioRunView): {
  done: number;
  total: number;
} {
  const total = Math.max(run.unitCount - run.inheritedUnits, 0);
  const done = Math.min(
    Math.max(run.completedUnits - run.inheritedUnits, 0),
    total,
  );
  return { done, total };
}

/** 版本在列表中的角色：当前采用、待采用或历史。 */
export function versionRole(
  run: ChapterAudioRunView,
): "current" | "pending" | "history" {
  if (run.adoption === "adopted") return "current";
  return run.adoption === "pending" ? "pending" : "history";
}

/**
 * 异常驱动审阅口径：归属未定（未知/歧义）且未经人工处理的片段才提示待处理；
 * 已明确归属的片段不因未逐段确认而进入待检查。
 */
export function segmentPending(segment: Segment): boolean {
  return (
    segment.review === "unreviewed" &&
    (segment.attribution.state === "unknown" ||
      segment.attribution.state === "ambiguous")
  );
}

/** 宿主以值抛出领域错误：`"busy"` 等字符串，或携带阻塞清单的对象。 */
export function blockersOf(cause: unknown): ChapterAudioBlocker[] | null {
  if (typeof cause !== "object" || cause === null || !("blocked" in cause))
    return null;
  const blocked = (cause as { blocked?: { blockers?: unknown } }).blocked;
  return Array.isArray(blocked?.blockers)
    ? (blocked.blockers as ChapterAudioBlocker[])
    : null;
}

export function chapterAudioModelList(models: ChapterAudioModel[]): string {
  return models
    .map(
      ({ backend, model, device }) =>
        `${backend}/${model} · ${device === "metal" ? "Metal" : device.toUpperCase()}`,
    )
    .join(" / ");
}

export function chapterVersionTime(
  createdAt: string,
  locale: string,
): string | null {
  const seconds = Number(createdAt);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 8.64e12)
    return null;
  return new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(seconds * 1000));
}

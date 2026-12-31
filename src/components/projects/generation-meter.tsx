import { useLingui } from "@lingui/react/macro";
import { CircularProgress } from "@/components/ui/progress";
import type { ChapterAudioRunView_Serialize as ChapterAudioRunView } from "@/lib/bindings";
import { derivedProgress } from "@/lib/chapter-audio";

export function GenerationMeter({
  run,
  elsewhere = false,
}: {
  run: ChapterAudioRunView;
  elsewhere?: boolean;
}) {
  const { t } = useLingui();
  const cancelling = run.status === "cancelling";
  // 派生任务只统计实际处理的单元：沿用的音频在建立时即为已定，不进入进度。
  const derived = derivedProgress(run);
  const counted =
    run.unitCount > 0 &&
    run.stage === "generating" &&
    (derived.total > 0 || run.inheritedUnits === 0);
  const ratio = counted
    ? Math.min(
        (run.inheritedUnits > 0 ? derived.done : run.completedUnits) /
          (run.inheritedUnits > 0 ? derived.total : run.unitCount),
        1,
      )
    : null;
  const redoing = run.inheritedUnits > 0;
  let label = redoing
    ? t`重做中 ${derived.done}/${derived.total}`
    : t`生成中 ${run.completedUnits}/${run.unitCount}`;
  if (cancelling)
    label =
      ratio == null
        ? t`停止中`
        : redoing
          ? t`停止中 ${derived.done}/${derived.total}`
          : t`停止中 ${run.completedUnits}/${run.unitCount}`;
  else if (run.stage === "concatenating") label = t`拼接中`;
  else if (run.stage === "analyzing_tone") label = t`分析语气中 · Liudev`;
  else if (run.stage === "loading") label = t`加载模型中`;
  else if (run.stage === "queued") label = t`等待引擎`;
  return (
    <GenerationStatus
      name={elsewhere ? t`「${run.chapterTitle}」的生成进度` : t`生成进度`}
      label={label}
      value={ratio == null ? null : ratio * 100}
    />
  );
}

export function GenerationStatus({
  label,
  name = label,
  value,
}: {
  label: string;
  name?: string;
  value: number | null;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <CircularProgress
        aria-label={name}
        value={value}
        getAriaValueText={() => label}
        className="size-5 text-muted-foreground"
      />
      <span
        className="min-w-0 truncate text-muted-foreground tabular-nums"
        title={label}
      >
        {label}
      </span>
    </div>
  );
}

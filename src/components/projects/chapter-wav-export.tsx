import { Trans, useLingui } from "@lingui/react/macro";
import {
  DownloadIcon,
  FolderOpenIcon,
  RotateCwIcon,
  SquareIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { CircularProgress } from "@/components/ui/progress";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { useChapterWavExport } from "@/hooks/use-chapter-wav-export";

export function ChapterWavExport({
  runId,
  wav,
}: {
  runId: string;
  wav: ReturnType<typeof useChapterWavExport>;
}) {
  const { t } = useLingui();
  const job = wav.job?.runId === runId ? wav.job : null;
  const problem = wav.problem?.runId === runId ? wav.problem.reason : null;
  const pending = wav.pending?.runId === runId ? wav.pending.action : null;
  const running = job?.status === "running";
  const cancelling = running && (wav.cancelling || pending === "cancel");
  const saved = job?.status === "succeeded";
  const messages = {
    busy: t`另有任务正在进行，请稍后重试。`,
    conflict: t`录音已变化，请打开章节核对当前版本。`,
    start: t`导出失败，请检查录音和保存位置。`,
    status: t`无法读取导出进度。`,
    cancel: t`未能取消导出。`,
    reveal: t`找不到已保存的文件。`,
  };
  const error = problem
    ? messages[problem]
    : job?.status === "failed"
      ? messages.start
      : null;
  const retry = !!error || job?.status === "cancelled";
  const saving = running && job.total > 0 && job.completed === job.total;
  const value =
    running && !cancelling && !saving && job.progress != null
      ? job.progress * 100
      : null;
  const progress = cancelling
    ? t`正在取消…`
    : saving
      ? t`正在保存`
      : value == null
        ? t`正在导出`
        : t`导出中 ${Math.floor(value)}%`;
  const label = cancelling
    ? progress
    : running
      ? t`取消导出`
      : saved
        ? t`再次导出 WAV`
        : retry
          ? t`重试导出 WAV`
          : t`导出 WAV`;
  return (
    <div className="flex shrink-0 flex-col items-end gap-1 text-xs @max-[28rem]/results:mx-2 @max-[28rem]/results:mb-3">
      <div className="flex items-center gap-1">
        {problem === "status" ? (
          <Button variant="outline" size="sm" onClick={wav.recheck}>
            <RotateCwIcon aria-hidden />
            <Trans>重新查询</Trans>
          </Button>
        ) : (
          <>
            {saved && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!!wav.pending}
                      aria-label={t`在文件夹中显示 ${job.filename}`}
                      onClick={() => void wav.perform("reveal", runId)}
                    >
                      <FolderOpenIcon aria-hidden />
                      <Trans>已导出</Trans>
                    </Button>
                  }
                />
                <TooltipContent>{t`在文件夹中显示 ${job.filename}`}</TooltipContent>
              </Tooltip>
            )}
            {running && (
              <CircularProgress
                value={value}
                aria-label={t`WAV 导出进度`}
                getAriaValueText={() => progress}
              />
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant={running || saved ? "ghost" : "outline"}
                    size={running || saved ? "icon-sm" : "sm"}
                    aria-label={label}
                    disabled={
                      !!wav.pending ||
                      cancelling ||
                      (wav.job?.status === "running" && !running)
                    }
                    onClick={() =>
                      void wav.perform(running ? "cancel" : "start", runId)
                    }
                  >
                    {pending === "start" ? (
                      <CircularProgress
                        aria-label={t`选择保存位置`}
                        value={null}
                      />
                    ) : running ? (
                      <SquareIcon aria-hidden />
                    ) : (
                      <DownloadIcon aria-hidden />
                    )}
                    {!running &&
                      !saved &&
                      (retry ? (
                        <Trans>重试导出</Trans>
                      ) : (
                        <Trans>导出 WAV</Trans>
                      ))}
                  </Button>
                }
              />
              <TooltipContent>
                {running ? `${progress} · ${label}` : label}
              </TooltipContent>
            </Tooltip>
          </>
        )}
      </div>
      {error && (
        <span role="alert" className="max-w-56 text-right text-destructive">
          {error}
        </span>
      )}
      <span role="status" className="sr-only">
        {saved
          ? t`已导出 ${job.filename}`
          : running
            ? progress
            : job?.status === "cancelled"
              ? t`已取消导出`
              : null}
      </span>
    </div>
  );
}

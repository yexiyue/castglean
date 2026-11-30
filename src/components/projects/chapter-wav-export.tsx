import { Trans, useLingui } from "@lingui/react/macro";
import { CheckIcon, CircleAlertIcon, DownloadIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import { commands } from "@/lib/bindings";
import { useChapterAudioExport } from "./use-chapter-audio-export";

export function ChapterWavExport({ audio }: { audio: ChapterAudio }) {
  const { t } = useLingui();
  const [resultId, setResultId] = useState<string | null>(null);
  const [revealFailed, setRevealFailed] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const {
    exported,
    exportStatus,
    exportable,
    exportFailed,
    exportStarting,
    cancelling,
    startExport,
    cancelExport,
  } = useChapterAudioExport(audio);
  const sameRun = exported?.runId === exportStatus?.run.id;
  const running = sameRun && exported?.status === "running";
  const busy = running || exportStarting;
  const saved = !busy && sameRun && exported?.status === "succeeded";
  const failed =
    !busy && (exportFailed || (sameRun && exported?.status === "failed"));
  const stopped = !busy && sameRun && exported?.status === "cancelled";
  const oldComposition =
    saved && exported.revision !== exportStatus?.arrangement.revision;
  const awaitingAdoption =
    audio.status?.run.status === "succeeded" &&
    audio.status.run.adoption !== "adopted" &&
    (!audio.pending || audio.viewing);
  const saving =
    running && exported.total > 0 && exported.completed >= exported.total;
  const fraction =
    running &&
    !saving &&
    !cancelling &&
    !exportFailed &&
    typeof exported.progress === "number" &&
    Number.isFinite(exported.progress)
      ? Math.max(0, Math.min(1, exported.progress))
      : null;
  const percent =
    fraction == null ? null : Math.min(99, Math.floor(fraction * 100));
  let progressLabel = t`正在导出 WAV`;
  if (cancelling) {
    progressLabel = t`正在取消导出`;
  } else if (exportFailed) {
    progressLabel = t`正在重新读取导出进度`;
  } else if (saving) {
    progressLabel = t`正在保存 WAV`;
  } else if (percent !== null) {
    progressLabel = t({
      message: `正在写入 WAV ${percent}%`,
      comment:
        "Percentage of WAV audio frames already written to the temporary output.",
    });
  }

  const canCancel = running && !cancelling;
  let label = t`导出 WAV`;
  if (canCancel) {
    label = t`取消 WAV 导出`;
  } else if (busy) {
    label = progressLabel;
  } else if (saved) {
    label = t`查看已导出的 WAV`;
  } else if (failed || stopped) {
    label = t`重试导出 WAV`;
  } else if (awaitingAdoption) {
    label = t`采用后可导出 WAV`;
  }

  function start(): void {
    setResultId(null);
    void startExport();
  }

  async function reveal(): Promise<void> {
    if (!saved || revealing) return;
    setRevealFailed(false);
    setRevealing(true);
    try {
      await commands.chapterAudioExportReveal(exported.id);
    } catch {
      setRevealFailed(true);
    } finally {
      setRevealing(false);
    }
  }
  return (
    <Popover
      open={saved && resultId === exported.id}
      onOpenChange={(open) => {
        setRevealFailed(false);
        setResultId(open && saved ? exported.id : null);
      }}
    >
      <Tooltip>
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  data-slot="chapter-wav-export"
                  aria-label={label}
                  aria-disabled={
                    exportStarting ||
                    cancelling ||
                    (!busy && !saved && !exportable)
                  }
                  onClick={() => {
                    if (canCancel) void cancelExport();
                    else if (!busy && !saved && exportable) start();
                  }}
                />
              }
            />
          }
        >
          {busy ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              className="size-5"
            >
              <g
                className={
                  fraction != null
                    ? "origin-center -rotate-90"
                    : "origin-center motion-safe:animate-spin"
                }
                stroke="currentColor"
                strokeWidth="2"
              >
                <circle cx="12" cy="12" r="9" opacity="0.25" />
                <circle
                  cx="12"
                  cy="12"
                  r="9"
                  pathLength="100"
                  strokeLinecap="round"
                  strokeDasharray={`${fraction == null ? 22 : fraction * 100} 100`}
                />
              </g>
              {canCancel && (
                <rect
                  x="9"
                  y="9"
                  width="6"
                  height="6"
                  rx="1"
                  fill="currentColor"
                />
              )}
            </svg>
          ) : saved ? (
            <CheckIcon />
          ) : failed ? (
            <CircleAlertIcon />
          ) : (
            <DownloadIcon />
          )}
        </PopoverTrigger>
        <TooltipContent>
          {canCancel ? `${progressLabel} · ${label}` : label}
        </TooltipContent>
      </Tooltip>
      {busy && (
        <progress
          className="sr-only"
          aria-label={t`WAV 导出进度`}
          aria-valuetext={progressLabel}
          value={fraction ?? undefined}
          max={1}
        />
      )}
      <span role="status" className="sr-only">
        {saved ? (
          <>
            {exported.filename} · {oldComposition ? t`已导出旧版本` : t`已导出`}
          </>
        ) : stopped ? (
          t`WAV 导出已取消`
        ) : busy ? (
          cancelling ? (
            t`正在取消导出`
          ) : (
            t`正在导出 WAV`
          )
        ) : null}
      </span>
      {failed && (
        <span role="alert" className="sr-only">
          <Trans>导出未完成，请检查目标位置和音频文件。</Trans>
        </span>
      )}
      {saved && (
        <PopoverContent align="end" className="w-64">
          <PopoverTitle>
            {oldComposition ? t`已导出旧版本` : t`已导出`}
          </PopoverTitle>
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {exported.filename}
          </p>
          {revealFailed && (
            <p role="alert" className="text-xs text-destructive">
              <Trans>无法定位已保存的 WAV 文件</Trans>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={revealing}
              onClick={() => void reveal()}
            >
              <Trans>在文件夹中显示</Trans>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!exportable}
              onClick={start}
            >
              <Trans>再次导出 WAV</Trans>
            </Button>
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

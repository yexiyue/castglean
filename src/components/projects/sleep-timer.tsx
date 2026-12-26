import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState, useSyncExternalStore } from "react";
import { ClockIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import {
  cancelSleepTimer,
  setSleepStopGeneration,
  sleepMinutes,
  sleepTimerSnapshot,
  startSleepTimer,
  subscribeSleepTimer,
} from "@/lib/sleep-timer";
import { captureAnalyticsEvent } from "@/lib/telemetry";

export function SleepTimer() {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState("2");
  const stopId = useId();
  const { timer, stopGeneration, stopFailed } = useSyncExternalStore(
    subscribeSleepTimer,
    sleepTimerSnapshot,
  );
  const chapters = Number(count);
  const valid = Number.isSafeInteger(chapters) && chapters > 0;
  const start = (choice: Parameters<typeof startSleepTimer>[0]) => {
    startSleepTimer(choice);
    captureAnalyticsEvent("listening_timer_set", {
      timer_type: "minutes" in choice ? "minutes" : "chapters",
      stop_generation: sleepTimerSnapshot().stopGeneration,
    });
    setOpen(false);
  };
  let status = "";
  if (timer && "deadline" in timer) {
    const time = new Date(timer.deadline).toLocaleTimeString(i18n.locale);
    status = t`${time} 暂停播放`;
  } else if (timer) {
    status =
      timer.chapters === 1
        ? t`本章结束后暂停`
        : t`听完 ${timer.chapters} 章后暂停`;
  }
  const failure = t`未能确认生成已停止，请检查本书的生成任务。`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size="icon-sm"
                  variant={timer ? "secondary" : "ghost"}
                  className={
                    stopFailed
                      ? "text-destructive"
                      : timer
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                  }
                  data-action="sleep-timer"
                  aria-label={t`睡眠定时`}
                  aria-description={stopFailed ? failure : status || undefined}
                />
              }
            />
          }
        >
          <ClockIcon />
        </TooltipTrigger>
        <TooltipContent>
          {stopFailed ? failure : status || t`睡眠定时`}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="max-h-(--available-height) max-w-[calc(100vw-1rem)] gap-3 overflow-y-auto p-3"
      >
        <PopoverTitle>
          <Trans>睡眠定时</Trans>
        </PopoverTitle>
        {stopFailed && (
          <p role="alert" className="text-xs text-destructive">
            {failure}
          </p>
        )}
        {timer ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm tabular-nums">{status}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                cancelSleepTimer();
                setOpen(false);
              }}
            >
              <Trans>取消定时</Trans>
            </Button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              {sleepMinutes.map((minutes) => (
                <Button
                  key={minutes}
                  size="sm"
                  variant="outline"
                  onClick={() => start({ minutes })}
                >
                  <Trans>{minutes} 分钟</Trans>
                </Button>
              ))}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => start({ chapters: 1 })}
            >
              <Trans>本章结束后暂停</Trans>
            </Button>
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (valid) start({ chapters });
              }}
            >
              <Input
                type="number"
                min={1}
                step={1}
                required
                value={count}
                onChange={(event) => setCount(event.target.value)}
                aria-label={t`定时章数（含本章）`}
                className="h-7 w-16 rounded-md px-1.5 text-center tabular-nums"
              />
              <span className="flex-1 text-xs text-muted-foreground">
                <Trans>章（含本章）</Trans>
              </span>
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={!valid}
              >
                <Trans>开始定时</Trans>
              </Button>
            </form>
          </>
        )}
        <Label htmlFor={stopId} className="border-t pt-3 text-xs leading-snug">
          <Checkbox
            id={stopId}
            checked={stopGeneration}
            onCheckedChange={setSleepStopGeneration}
          />
          <Trans>定时结束时停止在播书的生成</Trans>
        </Label>
      </PopoverContent>
    </Popover>
  );
}

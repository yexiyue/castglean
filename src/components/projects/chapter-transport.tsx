import { useLingui } from "@lingui/react/macro";
import type { Ref } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import { cn } from "@/lib/utils";
import { ChapterSkipButton } from "./playback-queue";

export function ChapterTransport({
  player,
  queue,
  versionId,
  preview,
  firstListen,
  primaryButton,
}: {
  player: ChapterPlayerSession;
  queue: PlaybackQueueState;
  versionId?: string | null;
  preview?: { label: string; start: () => void };
  firstListen?: { label: string; start: () => void; disabled: boolean };
  primaryButton?: Ref<HTMLButtonElement>;
}) {
  const { t } = useLingui();
  const { state } = player;
  const matches = versionId === undefined || state.target?.runId === versionId;
  const continuous =
    versionId === undefined ? player.continuousControl : undefined;
  let action = preview?.start;
  let label = preview?.label ?? t`继续播放`;
  let Icon = PlayIcon;

  if (matches && state.failed && state.gapIndex == null) {
    action = player.retry;
    label = t`重试播放`;
    Icon = RotateCcwIcon;
  } else if (continuous?.waiting) {
    action = continuous.toggle;
    if (continuous.mediaFailed) {
      label = t`重试播放`;
      Icon = RotateCcwIcon;
    } else {
      label = continuous.paused ? t`恢复自动开播` : t`暂停自动开播`;
      Icon = continuous.paused ? PlayIcon : PauseIcon;
    }
  } else if (continuous || (matches && state.active)) {
    const playing = continuous ? !continuous.paused : state.playing;
    action = continuous?.toggle ?? player.toggle;
    label = playing ? t`暂停` : t`继续播放`;
    Icon = playing ? PauseIcon : PlayIcon;
  }

  return (
    <div
      className={cn(
        "col-start-2 flex h-11 items-center gap-1.5",
        !firstListen &&
          !action &&
          !queue.previous &&
          !queue.next &&
          "invisible",
      )}
    >
      <ChapterSkipButton queue={queue} direction="previous" />
      {firstListen && !action ? (
        <Button
          ref={primaryButton}
          data-action="chapter-audio-primary"
          data-transport-primary=""
          disabled={firstListen.disabled}
          onClick={firstListen.start}
          className="px-4"
        >
          <PlayIcon data-icon="inline-start" />
          {firstListen.label}
        </Button>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={primaryButton}
                data-transport-primary=""
                size="icon"
                className="rounded-full"
                aria-label={label}
                disabled={!action}
                onClick={() => action?.()}
              />
            }
          >
            <Icon />
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      )}
      <ChapterSkipButton queue={queue} direction="next" />
    </div>
  );
}

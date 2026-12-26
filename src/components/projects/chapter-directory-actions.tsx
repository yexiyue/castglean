import { Trans, useLingui } from "@lingui/react/macro";
import {
  CircleDashedIcon,
  EllipsisIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  VolumeIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ListeningManagement } from "@/hooks/use-listening-management";
import type { Chapter_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/utils";

export function ChapterDirectoryActions({
  chapter,
  tabIndex,
  current,
  failed,
  error,
  onPlay,
  management,
  description,
  resume,
  finished,
  retry,
  onEdit,
  editDisabled,
}: {
  chapter: Chapter_Serialize;
  tabIndex: number;
  current: boolean;
  failed?: boolean;
  error?: string;
  onPlay?: (chapterId: string) => void;
  management?: ListeningManagement;
  description?: string;
  resume?: boolean;
  finished?: boolean;
  retry?: boolean;
  onEdit?: (chapter: Chapter_Serialize) => void;
  editDisabled?: boolean;
}) {
  const { t } = useLingui();
  const { id, title } = chapter;
  const playable = resume || management?.playable.has(id);
  const pause = current && management?.playing && !failed;
  const playLabel = current
    ? failed
      ? t`重试播放`
      : pause
        ? t`暂停播放`
        : management
          ? t`继续播放`
          : t`正在播放`
    : !management || playable
      ? resume
        ? t`继续播放`
        : t`播放本章`
      : t`生成并播放`;
  const PlayState = pause
    ? PauseIcon
    : current && !management
      ? VolumeIcon
      : management && !playable && !current
        ? CircleDashedIcon
        : PlayIcon;
  const menuLabel = onEdit ? t`编辑章节` : t`章节操作`;

  function action(
    value: Parameters<ListeningManagement["act"]>[1],
    label: string,
  ) {
    if (!management) return null;
    return (
      <DropdownMenuItem
        data-action={value}
        disabled={management.busy}
        onClick={async () => {
          await management.act(id, value);
        }}
      >
        {label}
      </DropdownMenuItem>
    );
  }

  return (
    <>
      {(management || onPlay) && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-action="directory-play-chapter"
          data-chapter-id={id}
          aria-label={
            management
              ? t`${playLabel} ${title}`
              : current
                ? failed
                  ? t`重试播放 ${chapter.title}`
                  : t`正在播放 ${chapter.title}`
                : t`播放 ${chapter.title}`
          }
          aria-description={error ?? description}
          title={error ?? playLabel}
          disabled={management?.busy}
          tabIndex={tabIndex}
          className={cn(
            "pointer-events-auto",
            !current &&
              !management &&
              "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
          onClick={async (event) => {
            event.stopPropagation();
            if (management) await management.act(id, "play");
            else onPlay?.(id);
          }}
        >
          <PlayState
            aria-hidden
            className={cn(
              "size-3.5 text-muted-foreground",
              current && "text-playback",
              current && failed && "text-destructive",
              management &&
                !playable &&
                !current &&
                "group-hover/row:hidden group-focus-visible/button:hidden",
            )}
          />
          {management && !playable && !current && (
            <PlayIcon
              aria-hidden
              className="hidden size-3.5 group-hover/row:block group-focus-visible/button:block"
            />
          )}
        </Button>
      )}
      {(onEdit || management) && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={menuLabel}
                title={management ? t`章节操作` : menuLabel}
                disabled={!management && editDisabled}
                tabIndex={tabIndex}
                className="pointer-events-auto opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 data-open:opacity-100"
              />
            }
          >
            <EllipsisIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className={management ? "w-auto min-w-44" : undefined}
          >
            {management && (
              <>
                <div className="max-w-64 px-1.5 py-1 text-xs text-muted-foreground">
                  {description}
                </div>
                {current && action("play", playLabel)}
                {resume && action("resume", t`从书签继续`)}
                {(playable || current) && action("restart", t`从头播放`)}
                {!playable && !current && action("play", t`生成并播放`)}
                {action("range", t`从此章连播`)}
                <DropdownMenuSeparator />
                {retry && action("retry", t`重试生成`)}
                {action("prepare", t`仅生成本章`)}
                {action("append", t`加入队尾`)}
                {action("next", t`下一章生成`)}
                {action("now", t`立即优先生成`)}
                <DropdownMenuSeparator />
                {!finished && action("finish", t`标记为已听完`)}
                {finished !== undefined && action("reset", t`重置收听进度`)}
              </>
            )}
            {onEdit && (
              <DropdownMenuItem
                disabled={editDisabled}
                onClick={() => onEdit(chapter)}
              >
                <PencilIcon />
                <Trans>编辑章节</Trans>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

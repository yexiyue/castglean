import { useLingui } from "@lingui/react/macro";
import {
  AudioLinesIcon,
  ChevronDownIcon,
  HistoryIcon,
  ListFilterIcon,
  VolumeIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DirectoryFilter } from "./chapter-directory-listening";

export function ChapterDirectoryFilters({
  filter,
  onFilter,
  playingId,
  generatingId,
  onReveal,
}: {
  filter: DirectoryFilter;
  onFilter: (filter: DirectoryFilter) => void;
  playingId?: string;
  generatingId?: string;
  onReveal: (chapterId: string) => void;
}) {
  const { t } = useLingui();
  const labels = {
    all: t`全部`,
    playable: t`可播放`,
    missing: t`未生成`,
    generating: t`生成中`,
    failed: t`失败`,
    unfinished: t`未听完`,
    recent: t`最近收听`,
  } satisfies Record<DirectoryFilter, string>;

  return (
    <div
      data-slot="chapter-directory-filters"
      className="flex shrink-0 items-center gap-1 border-b px-2 py-1"
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 shrink px-1.5"
            />
          }
          aria-label={t`筛选章节`}
          aria-description={labels[filter]}
        >
          <ListFilterIcon />
          <span className="truncate">{labels[filter]}</span>
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-auto min-w-36">
          <DropdownMenuRadioGroup value={filter} onValueChange={onFilter}>
            {Object.entries(labels).map(([value, label]) => (
              <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        size="icon-sm"
        variant="ghost"
        className="ml-auto aria-pressed:bg-accent"
        aria-label={labels.recent}
        title={labels.recent}
        aria-pressed={filter === "recent"}
        onClick={() => onFilter(filter === "recent" ? "all" : "recent")}
      >
        <HistoryIcon />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t`定位播放章`}
        title={t`定位播放章`}
        disabled={!playingId}
        onClick={() => playingId && onReveal(playingId)}
      >
        <VolumeIcon />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t`定位生成章`}
        title={t`定位生成章`}
        disabled={!generatingId}
        onClick={() => generatingId && onReveal(generatingId)}
      >
        <AudioLinesIcon />
      </Button>
    </div>
  );
}

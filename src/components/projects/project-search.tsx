import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import { BookOpenIcon, FileTextIcon, SearchIcon } from "@/components/icons";
import { ListResults } from "@/components/resource-list";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type { Chapter_Serialize } from "@/lib/bindings";
import { desktop, useLocalProjects } from "@/lib/local-projects";

export function ProjectSearch({
  chapters = [],
  onChapter,
}: {
  chapters?: readonly Chapter_Serialize[];
  onChapter?: (chapter: Chapter_Serialize) => void;
}) {
  const { t } = useLingui();
  const {
    setImportRequest: openImport,
    projects,
    loading,
    loadError,
    hasProjectList,
    reloadProjects,
  } = useLocalProjects();
  const waitingForProjects =
    desktop && !hasProjectList && projects.length === 0;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const keyword = query.trim().toLocaleLowerCase();
  const ordinal = /^\d+$/.test(keyword) ? Number(keyword) : null;
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = t`全局搜索`;
  const matchingProjects = open
    ? projects
        .filter((project) =>
          project.title.toLocaleLowerCase().includes(keyword),
        )
        .slice(0, 40)
    : [];
  const matchingChapters = open
    ? chapters
        .filter((chapter, index) =>
          ordinal === null
            ? chapter.title.toLocaleLowerCase().includes(keyword)
            : index + 1 === ordinal,
        )
        .slice(0, 40)
    : [];
  const projectItems = matchingProjects.map((project) => ({
    key: `project:${project.id}`,
    title: project.title,
    type: t`工程`,
    icon: BookOpenIcon,
    select: () => {
      if (project.sourceCount === 0)
        openImport(
          { kind: "open", draft: project.id },
          trigger.current ?? undefined,
        );
      else void navigate({ to: "/project/$id", params: { id: project.id } });
    },
  }));
  const chapterItems = matchingChapters.map((chapter) => ({
    key: `chapter:${chapter.id}`,
    title: chapter.title,
    type: t`章节`,
    icon: FileTextIcon,
    select: () => onChapter?.(chapter),
  }));
  const items =
    ordinal === null
      ? [...projectItems, ...chapterItems]
      : [...chapterItems, ...projectItems];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setQuery("");
        setOpen(next);
      }}
    >
      <DialogTrigger
        render={<Button ref={trigger} size="icon-sm" variant="ghost" />}
        aria-label={label}
        title={label}
      >
        <SearchIcon />
      </DialogTrigger>
      <DialogContent initialFocus={input} scrollable="standard" padding="none">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4">
          <Combobox<(typeof items)[number]>
            inline
            open
            autoHighlight
            items={items}
            filter={null}
            inputValue={query}
            onInputValueChange={setQuery}
            itemToStringLabel={(item) => item.title}
            itemToStringValue={(item) => item.key}
            onValueChange={(item) => {
              if (!item) return;
              setOpen(false);
              item.select();
            }}
          >
            <ComboboxInput
              ref={input}
              aria-label={label}
              placeholder={chapters.length ? t`搜索工程或章节` : t`搜索工程`}
              showTrigger={false}
            />
            <ComboboxEmpty className="[&:not(:empty)]:flex">
              {waitingForProjects && loading ? (
                <ListResults scroll={false} loadingLabel={t`正在读取本地工程…`}>
                  <ul>
                    {[1, 2, 3, 4].map((row) => (
                      <li
                        key={row}
                        className="flex min-h-8 items-center gap-2 px-2"
                      >
                        <Skeleton className="size-4 shrink-0" />
                        <Skeleton className="h-4 w-32" />
                      </li>
                    ))}
                  </ul>
                </ListResults>
              ) : waitingForProjects && loadError ? (
                <AppState
                  kind="error"
                  compact
                  className="min-h-32"
                  title={<Trans>无法读取本地工程列表。</Trans>}
                  actions={
                    <Button variant="ghost" size="sm" onClick={reloadProjects}>
                      <Trans>重新读取</Trans>
                    </Button>
                  }
                />
              ) : (
                <AppState
                  kind="search"
                  compact
                  className="min-h-32"
                  title={<Trans>没有匹配结果</Trans>}
                />
              )}
            </ComboboxEmpty>
            <ComboboxList
              aria-label={label}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              {(item) => (
                <ComboboxItem key={item.key} value={item}>
                  <item.icon />
                  <span className="min-w-0 flex-1 truncate" title={item.title}>
                    {item.title}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {item.type}
                  </span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </Combobox>
        </div>
      </DialogContent>
    </Dialog>
  );
}

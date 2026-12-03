import { Trans, useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list";
import { ChevronDownIcon, MessageSquarePlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { useAiSession } from "@/hooks/use-ai-session";

export function SessionPalette({
  ai,
  onNewSession = ai.newSession,
}: {
  ai: ReturnType<typeof useAiSession>;
  onNewSession?: () => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title =
    ai.snapshot?.session.title ??
    ai.sessions.find((session) => session.id === ai.sessionId)?.title ??
    t`新建会话`;
  const label = t`切换会话`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        ref={trigger}
        render={<Button size="sm" variant="ghost" />}
        className="max-w-full min-w-0"
        aria-label={t({
          message: `切换会话：${title}`,
          comment:
            "Accessible name of the history popover trigger, including the active conversation title",
        })}
        title={title}
      >
        <span className="truncate">{title}</span>
        <ChevronDownIcon className="shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        initialFocus={input}
        finalFocus={trigger}
        className="max-h-(--available-height) max-w-[calc(100vw-1rem)] overflow-y-auto"
      >
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        <ThreadList
          threads={ai.sessions}
          activeId={ai.sessionId}
          inputRef={input}
          onSelect={(id) => {
            setOpen(false);
            ai.selectSession(id);
          }}
        />
        <div className="flex flex-wrap gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setOpen(false);
              onNewSession();
            }}
          >
            <MessageSquarePlusIcon />
            <Trans>新建会话</Trans>
          </Button>
          {ai.hasMoreSessions ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={loadingMore}
              onClick={async () => {
                setLoadingMore(true);
                try {
                  await ai.loadSessions();
                } finally {
                  setLoadingMore(false);
                }
              }}
            >
              <Trans>读取更多会话</Trans>
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

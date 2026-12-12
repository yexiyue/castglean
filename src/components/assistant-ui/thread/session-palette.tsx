import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list";
import { focusSessionAnswer } from "@/components/assistant-ui/input/session-input";
import { ChevronDownIcon, MessageSquarePlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { useAiSession } from "@/hooks/use-ai-session";
import { type ActiveSession, commands } from "@/lib/bindings";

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
  const [activity, setActivity] = useState<ActiveSession[]>([]);
  const [activityError, setActivityError] = useState(false);
  const [answerSession, setAnswerSession] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    let timer: number;
    async function read() {
      try {
        const rows = await commands.agentSessionActivity(ai.projectId);
        if (live) {
          setActivity(rows);
          setActivityError(false);
        }
      } catch {
        if (live) setActivityError(true);
      }
      if (live) timer = window.setTimeout(read, 2500);
    }
    void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, ai.projectId]);
  useEffect(() => {
    if (
      !answerSession ||
      open ||
      ai.loading ||
      ai.snapshot?.session.id !== answerSession
    )
      return;
    if (!ai.snapshot.interrupts.length) {
      setAnswerSession(null);
      return;
    }
    const focus = () => {
      if (focusSessionAnswer(`agent-answers-${answerSession}`)) {
        observer.disconnect();
        setAnswerSession(null);
      }
    };
    const observer = new MutationObserver(focus);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["inert", "aria-busy"],
    });
    const frame = requestAnimationFrame(focus);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [answerSession, open, ai.loading, ai.snapshot]);
  const labels = {
    running: t`运行中`,
    question: t`待回答`,
    approval: t`待审批`,
  };
  const activeIds = new Set(activity.map((row) => row.id));
  const threads = [
    ...activity.map((row) => ({ ...row, activity: labels[row.activity] })),
    ...ai.sessions.filter((row) => !activeIds.has(row.id)),
  ];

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
        finalFocus={answerSession ? false : trigger}
        className="max-h-(--available-height) max-w-[calc(100vw-1rem)] overflow-y-auto"
      >
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        <ThreadList
          threads={threads}
          activeId={ai.sessionId}
          inputRef={input}
          onSelect={(id) => {
            const target = activity.find((row) => row.id === id);
            setAnswerSession(
              target && target.activity !== "running" ? id : null,
            );
            setOpen(false);
            ai.selectSession(id, !!target && target.activity !== "running");
          }}
        />
        {activityError && (
          <span
            role="status"
            className="text-xs text-muted-foreground"
          >{t`会话状态暂时不可用`}</span>
        )}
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

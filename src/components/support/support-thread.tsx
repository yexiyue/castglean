import { Trans, useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSupportThread } from "@/hooks/use-support-thread";
import type { SupportClient } from "@/lib/support/client";
import type { Message } from "@/lib/support/model";
import { cn } from "@/lib/utils";

export function SupportThread({
  client,
  id,
  sent,
  acknowledge,
}: {
  client: SupportClient;
  id: string;
  sent?: Message[];
  acknowledge: (id: string) => void;
}) {
  const { i18n, t } = useLingui();
  const authors = { me: t`我`, automated: t`自动回复`, team: t`开发团队` };
  const pane = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const { visible, failed, refresh } = useSupportThread(
    client,
    id,
    atEnd,
    acknowledge,
    sent,
  );
  useLayoutEffect(() => {
    const el = pane.current;
    if (el && atEnd && visible?.length) el.scrollTop = el.scrollHeight;
  }, [atEnd, visible?.length]);

  return (
    <>
      <div
        ref={pane}
        role="log"
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"
        onScroll={(event) => {
          const el = event.currentTarget;
          setAtEnd(el.scrollHeight - el.scrollTop - el.clientHeight < 12);
        }}
      >
        {!visible && !failed && <Trans>正在加载对话…</Trans>}
        {visible?.map((item) => {
          const mine = item.author === "me";
          return (
            <div
              key={item.id}
              className={cn(
                "flex flex-col gap-1",
                mine ? "items-end" : "items-start",
              )}
            >
              <div className="flex gap-2 text-xs text-muted-foreground">
                {authors[item.author]}
                <time dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleString(i18n.locale, {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </time>
              </div>
              <p
                className={cn(
                  "max-w-[88%] wrap-anywhere whitespace-pre-wrap select-text",
                  mine && "rounded-lg bg-muted px-3 py-2",
                )}
              >
                {item.text}
              </p>
            </div>
          );
        })}
      </div>
      {failed && (
        <div
          role="alert"
          className="flex items-center gap-2 px-5 text-sm text-destructive"
        >
          <Trans>对话更新失败</Trans>
          <Button variant="link" onClick={refresh}>
            <Trans>重试</Trans>
          </Button>
        </div>
      )}
    </>
  );
}

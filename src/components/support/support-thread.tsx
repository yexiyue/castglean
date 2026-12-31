import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSupportThread } from "@/hooks/use-support-thread";
import type { SupportClient } from "@/lib/support/client";
import type { Message } from "@/lib/support/model";
import { cn } from "@/lib/utils";
import { SupportPicture } from "./support-picture";

// Only touch the LRU when the user scrolls near this attachment.
function CachedPicture({
  client,
  ticket,
  message,
  index,
}: {
  client: SupportClient;
  ticket: string;
  message: string;
  index: number;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [file, setFile] = useState<File | null>();
  useEffect(() => {
    if (!marker.current) return;
    let disposed = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (disposed || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void client.cachedImage(ticket, message, index).then((image) => {
          if (!disposed) setFile(image);
        });
      },
      { rootMargin: "160px" },
    );
    observer.observe(marker.current);
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [client, ticket, message, index]);
  if (file === undefined) return <span ref={marker} className="size-px" />;
  return file ? <SupportPicture picture={file} index={index + 1} /> : null;
}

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
    if (!el || !atEnd || !visible?.length) return;
    const follow = () => {
      el.scrollTop = el.scrollHeight;
    };
    follow();
    el.addEventListener("load", follow, true);
    return () => el.removeEventListener("load", follow, true);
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
              {item.text && (
                <p
                  className={cn(
                    "max-w-[88%] wrap-anywhere whitespace-pre-wrap select-text",
                    mine && "rounded-lg bg-muted px-3 py-2",
                  )}
                >
                  {item.text}
                </p>
              )}
              {item.pictures?.map((picture, i) => (
                <SupportPicture
                  key={typeof picture === "string" ? picture : picture.name}
                  picture={picture}
                  index={i + 1}
                />
              ))}
              {mine &&
                !item.pictures?.length &&
                item.imageSlots?.map((index) => (
                  <CachedPicture
                    key={index}
                    client={client}
                    ticket={id}
                    message={item.id}
                    index={index}
                  />
                ))}
              {item.unavailable?.map((name) => (
                <p
                  key={name}
                  className="max-w-[88%] text-xs wrap-anywhere text-muted-foreground"
                >
                  {name && !item.text.includes(name) && <span>{name} · </span>}
                  <Trans>此图片无法在当前会话中查看</Trans>
                </p>
              ))}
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

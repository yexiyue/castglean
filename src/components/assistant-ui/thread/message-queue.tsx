import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  PencilIcon,
  TrashIcon,
} from "@/components/icons";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useWorkspaceState } from "@/lib/desktop-session";
import type { QueueAdd } from "@/hooks/use-message-queue";
import type { useAiSession } from "@/hooks/use-ai-session";
import type {
  QueueEdit_Deserialize as QueueEdit,
  WorkspaceContext,
} from "@/lib/bindings";

type Ai = ReturnType<typeof useAiSession>;

export function FollowupQueue({
  ai,
  text,
  draftKey,
  context,
  showAdd,
  requestReady,
  onAdded,
}: {
  ai: Ai;
  text: string;
  draftKey: string;
  context?: Partial<WorkspaceContext>;
  showAdd: boolean;
  requestReady: boolean;
  onAdded: () => void;
}) {
  const { t } = useLingui();
  const { queue, edit, pendingAdd, unavailable, reload } = ai.messageQueue;
  const [editing, setEditing] = useWorkspaceState<{
    id: string;
    text: string;
    revision: number;
    conflict?: boolean;
  } | null>(ai.projectId, `agentQueueEdit:${ai.sessionId}`, null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function perform<T>(operation: () => Promise<T>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      return await operation();
    } catch (e) {
      setError(
        e === "conflict"
          ? t`队列已更新，请核对后重试。`
          : t`未能更新队列，请重试。`,
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const change = (action: QueueEdit, revision = queue?.revision) =>
    perform(() => edit(action, revision));

  async function add() {
    let submitted: QueueAdd;
    if (pendingAdd) {
      submitted = pendingAdd;
    } else {
      const binding = ai.queueBinding();
      if (
        !showAdd ||
        !requestReady ||
        !binding?.workspaceContext ||
        !text.trim()
      )
        return;
      submitted = {
        draftKey,
        item: {
          ...binding,
          workspaceContext: { ...binding.workspaceContext, ...context },
          text,
          id: crypto.randomUUID(),
        },
      };
    }
    await perform(async () => {
      await ai.messageQueue.add(submitted);
      if (submitted.draftKey === draftKey) onAdded();
    });
  }
  const retry = unavailable && (
    <Button variant="ghost" size="xs" onClick={() => void reload()}>
      {t`重新读取消息队列`}
    </Button>
  );
  if (!queue) return retry;
  const items = queue.items;
  if (!items.length && !(showAdd && (pendingAdd || text.trim())) && !error)
    return retry;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {retry}
      {items.length > 0 && (
        <Popover>
          <PopoverTrigger render={<Button variant="ghost" size="xs" />}>
            <ClockIcon />
            {queue.paused ? t`队列已暂停` : t`待发送`} · {items.length}
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="start"
            className="max-h-[min(60dvh,var(--available-height))] overflow-y-auto"
          >
            <PopoverTitle>{t`待发送消息`}</PopoverTitle>
            <ol className="grid gap-2">
              {items.map((item, index) => (
                <li
                  key={item.id}
                  className="flex min-w-0 flex-wrap items-center gap-1 border-b pb-1.5 last:border-0"
                >
                  {editing?.id === item.id ? (
                    <>
                      {editing.conflict && (
                        <p className="w-full text-xs text-muted-foreground">
                          {item.text}
                        </p>
                      )}
                      <Textarea
                        aria-label={t`编辑待发送消息`}
                        value={editing.text}
                        onChange={(e) =>
                          setEditing({ ...editing, text: e.target.value })
                        }
                      />
                      <Button
                        size="xs"
                        disabled={busy || !editing.text.trim()}
                        onClick={async () => {
                          const saved = await change(
                            { type: "edit", id: item.id, text: editing.text },
                            editing.conflict
                              ? queue.revision
                              : editing.revision,
                          );
                          setEditing((current) => {
                            if (
                              !current ||
                              current.id !== item.id ||
                              current.revision !== editing.revision
                            )
                              return current;
                            if (!saved) return { ...current, conflict: true };
                            return current.text === editing.text
                              ? null
                              : {
                                  ...current,
                                  revision: saved.revision,
                                  conflict: false,
                                };
                          });
                        }}
                      >{t`保存`}</Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setEditing(null)}
                      >{t`取消`}</Button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 text-sm wrap-anywhere whitespace-pre-wrap">
                        {item.text}
                      </span>
                      <div className="flex items-center">
                        <TooltipIconButton
                          tooltip={t`编辑待发送消息`}
                          disabled={busy}
                          onClick={() =>
                            setEditing({
                              id: item.id,
                              text: item.text,
                              revision: queue.revision,
                            })
                          }
                        >
                          <PencilIcon />
                        </TooltipIconButton>
                        <TooltipIconButton
                          tooltip={t`上移`}
                          disabled={busy || index === 0}
                          onClick={() =>
                            void change({
                              type: "move",
                              id: item.id,
                              index: index - 1,
                            })
                          }
                        >
                          <ArrowUpIcon />
                        </TooltipIconButton>
                        <TooltipIconButton
                          tooltip={t`下移`}
                          disabled={busy || index === items.length - 1}
                          onClick={() =>
                            void change({
                              type: "move",
                              id: item.id,
                              index: index + 1,
                            })
                          }
                        >
                          <ArrowDownIcon />
                        </TooltipIconButton>
                        <TooltipIconButton
                          tooltip={t`移除待发送消息`}
                          disabled={busy}
                          onClick={() =>
                            void change({ type: "remove", id: item.id })
                          }
                        >
                          <TrashIcon />
                        </TooltipIconButton>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ol>
            {queue.paused && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !requestReady}
                onClick={() => {
                  const binding = ai.queueBinding();
                  if (binding)
                    void change({
                      type: "resume",
                      configuration: binding.configuration,
                      revision: binding.expectedProjectRevision,
                    });
                }}
              >{t`用当前配置继续队列`}</Button>
            )}
          </PopoverContent>
        </Popover>
      )}
      {showAdd && (pendingAdd || !!text.trim()) && (
        <Button
          variant="ghost"
          size="xs"
          disabled={
            busy || (!pendingAdd && (!requestReady || items.length >= 32))
          }
          onClick={() => void add()}
        >
          <ClockIcon />
          {pendingAdd ? t`重试原请求` : t`完成后再做`}
        </Button>
      )}
      {!!error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}

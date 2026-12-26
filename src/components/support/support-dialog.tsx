import { Trans, useLingui } from "@lingui/react/macro";
import { ArrowLeftIcon, PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { SupportInbox } from "@/hooks/use-support-inbox";
import { messageLimit } from "@/lib/support/model";
import { SupportThread } from "./support-thread";

function History({ inbox }: { inbox: SupportInbox }) {
  const { i18n } = useLingui();
  return (
    <>
      <DialogBody className="gap-0 p-2">
        {inbox.storageUnavailable ? (
          <p role="alert" className="p-3">
            <Trans>
              无法读取本机反馈记录。请检查存储权限，或断开后重新开始。
            </Trans>
          </p>
        ) : (
          <>
            {inbox.poll.failed && (
              <div
                role="alert"
                className="flex items-center gap-2 px-3 text-destructive"
              >
                <Trans>反馈列表更新失败</Trans>
                <Button variant="link" onClick={inbox.poll.refresh}>
                  <Trans>重试</Trans>
                </Button>
              </div>
            )}
            {!inbox.tickets && !inbox.poll.failed && (
              <p className="p-3">
                <Trans>正在加载反馈…</Trans>
              </p>
            )}
            {inbox.tickets?.length === 0 && (
              <p className="p-3 text-muted-foreground">
                <Trans>暂无反馈</Trans>
              </p>
            )}
            {inbox.tickets?.map((item) => (
              <Button
                key={item.id}
                variant="ghost"
                className="h-auto w-full justify-start gap-3 p-3 text-left"
                onClick={() => inbox.navigate({ id: item.id })}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    {item.preview || <Trans>查看对话</Trans>}
                  </span>
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    {new Date(item.updatedAt).toLocaleString(i18n.locale, {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                    {item.resolved && <Trans> · 已解决</Trans>}
                  </span>
                </span>
                {item.unread && (
                  <span className="text-xs text-destructive">
                    <Trans>新回复</Trans>
                  </span>
                )}
              </Button>
            ))}
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <Button
          className="mr-auto"
          variant="ghost"
          onClick={() => inbox.navigate("forget")}
        >
          <Trans>断开本机</Trans>
        </Button>
        {!inbox.storageUnavailable && (
          <Button onClick={() => inbox.navigate("new")}>
            <PlusIcon />
            <Trans>新建反馈</Trans>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function Composer({ inbox }: { inbox: SupportInbox }) {
  const { t } = useLingui();
  const isNew = inbox.screen === "new";
  const action = isNew ? t`发送反馈` : t`发送回复`;
  return (
    <div className="grid gap-2 px-5 py-4">
      <Textarea
        aria-label={t`反馈内容`}
        maxLength={messageLimit}
        className={
          isNew ? "max-h-48 min-h-28 resize-none" : "max-h-28 resize-none"
        }
        value={inbox.text}
        disabled={inbox.sending}
        onChange={(e) => inbox.setText(e.target.value)}
        placeholder={
          isNew ? t`描述遇到的问题，或告诉我们你的建议…` : t`补充信息或回复…`
        }
      />
      {inbox.error && (
        <p role="alert" className="text-sm text-destructive">
          {inbox.error === "storage" ? (
            <Trans>无法保存本机会话，消息未发送。请检查存储权限。</Trans>
          ) : (
            <Trans>无法确认送达，请先查看对话记录再重试。</Trans>
          )}
        </p>
      )}
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground tabular-nums">
          {inbox.text.length} / {messageLimit}
        </span>
        <Button
          disabled={inbox.sending || !inbox.text.trim()}
          onClick={() => void inbox.send()}
        >
          {inbox.sending ? t`发送中…` : action}
        </Button>
      </div>
    </div>
  );
}

export function SupportDialog({ inbox }: { inbox: SupportInbox }) {
  const { t } = useLingui();
  const { screen, thread, connected, sending, navigate } = inbox;
  const title = {
    new: t`新建反馈`,
    inbox: t`意见反馈`,
    thread: t`反馈对话`,
    forget: t`断开本机反馈会话？`,
  };
  return (
    <Dialog
      open={!!screen}
      onOpenChange={(next) => {
        if (!next) navigate(null);
      }}
    >
      <DialogContent
        scrollable="standard"
        className={thread ? "h-[min(36rem,80dvh)]" : undefined}
        showCloseButton={!sending}
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            {connected && (thread || screen === "new") && (
              <Button
                aria-label={t`返回反馈列表`}
                variant="ghost"
                size="icon-sm"
                className="-ml-2"
                disabled={sending}
                onClick={() => navigate("inbox")}
              >
                <ArrowLeftIcon />
              </Button>
            )}
            <DialogTitle>{title[screen ?? "inbox"]}</DialogTitle>
          </div>
        </DialogHeader>
        {screen === "inbox" && <History inbox={inbox} />}
        {screen === "forget" && (
          <>
            <DialogBody>
              <DialogDescription>
                <Trans>
                  断开后，本机将无法再查看这些对话，未发送的草稿也会清空。开发团队仍保留已收到的消息。
                </Trans>
              </DialogDescription>
              {inbox.error && (
                <p role="alert">
                  <Trans>断开失败，请检查存储权限。</Trans>
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={() => navigate("inbox")}>
                <Trans>取消</Trans>
              </Button>
              <Button variant="destructive" onClick={inbox.forget}>
                <Trans>确认断开</Trans>
              </Button>
            </DialogFooter>
          </>
        )}
        {screen === "new" && (
          <DialogBody className="gap-0 p-0">
            <DialogDescription className="px-5 pt-4">
              <Trans>
                消息通过 PostHog
                发给开发团队。你可以在这台设备上查看回复。请勿发送小说原文、密钥或个人信息。
              </Trans>
            </DialogDescription>
            <Composer inbox={inbox} />
          </DialogBody>
        )}
        {thread && connected && (
          <>
            <SupportThread
              key={thread.id}
              client={connected}
              id={thread.id}
              sent={thread.sent}
              acknowledge={inbox.acknowledge}
            />
            <div className="max-h-[52%] overflow-y-auto border-t">
              <Composer inbox={inbox} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

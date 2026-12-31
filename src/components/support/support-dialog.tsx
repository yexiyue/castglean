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
import type { SupportInbox } from "@/hooks/use-support-inbox";
import { Composer } from "./support-composer";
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
        data-support-dialog=""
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
                {inbox.storageUnavailable ? (
                  <Trans>
                    无法识别本机会话。断开后，请在存储管理中清理残留的反馈图片。开发团队仍保留已收到的消息。
                  </Trans>
                ) : (
                  <Trans>
                    断开后，本机将无法再查看这些对话，并会清空草稿和本次会话的图片缓存。开发团队仍保留已收到的消息。
                  </Trans>
                )}
              </DialogDescription>
              {inbox.error && (
                <p role="alert">
                  <Trans>断开失败，请检查存储权限。</Trans>
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                disabled={sending}
                variant="outline"
                onClick={() => navigate("inbox")}
              >
                <Trans>取消</Trans>
              </Button>
              <Button
                disabled={sending}
                variant="destructive"
                onClick={inbox.forget}
              >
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
            <div className="max-h-[65%] overflow-y-auto border-t">
              <Composer key={thread.id} inbox={inbox} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

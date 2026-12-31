import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { PlusIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useDragImport } from "@/hooks/use-drag-import";
import type { SupportInbox } from "@/hooks/use-support-inbox";
import { commands } from "@/lib/bindings";
import {
  base64Blob,
  imageTypes,
  maxImages,
  prepareImages,
} from "@/lib/support/images";
import { messageLimit } from "@/lib/support/model";
import { cn } from "@/lib/utils";
import { SupportPicture } from "./support-picture";

function Preview({
  file,
  index,
  disabled,
  remove,
}: {
  file: File;
  index: number;
  disabled: boolean;
  remove: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="relative shrink-0">
      <SupportPicture picture={file} index={index} thumbnail />
      <Button
        aria-label={t`移除图片 ${index}`}
        disabled={disabled}
        variant="outline"
        size="icon-xs"
        className="absolute -top-1.5 -right-1.5 rounded-full bg-popover"
        onClick={remove}
      >
        <XIcon />
      </Button>
    </div>
  );
}

async function nativeFiles() {
  const items = await commands.takeSupportImages();
  return items.map(base64Blob);
}

export function Composer({ inbox }: { inbox: SupportInbox }) {
  const { t } = useLingui();
  const { images, sending } = inbox;
  const isNew = inbox.screen === "new";
  const action = isNew ? t`发送反馈` : t`发送回复`;
  const picker = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [issue, setIssue] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function add(files: Blob[] | (() => Promise<Blob[]>)) {
    if (active.current || sending) return;
    const run = new AbortController();
    active.current = run;
    setChecking(true);
    setIssue(false);
    try {
      const prepared = await prepareImages(
        typeof files === "function" ? await files() : files,
        images.length,
      );
      if (!run.signal.aborted) inbox.setImages([...images, ...prepared]);
    } catch {
      if (!run.signal.aborted) setIssue(true);
    } finally {
      active.current = null;
      if (!run.signal.aborted) setChecking(false);
    }
  }
  const dragging = useDragImport(() => void add(nativeFiles), "support");
  const busy = sending || checking;
  return (
    <div
      data-support-composer=""
      className="grid min-w-0 grid-cols-1 gap-2 px-5 py-3"
    >
      <Textarea
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length)
            void add(Array.from(e.dataTransfer.files));
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            void add(Array.from(e.clipboardData.files));
          }
        }}
        aria-label={t`反馈内容`}
        maxLength={messageLimit}
        className={cn(
          "resize-none",
          isNew && !images.length ? "max-h-48 min-h-28" : "max-h-24 min-h-16",
          dragging && "ring-2 ring-ring",
        )}
        value={inbox.text}
        disabled={sending}
        onChange={(e) => inbox.setText(e.target.value)}
        placeholder={
          isNew ? t`描述遇到的问题，或粘贴、拖入截图…` : t`回复或粘贴截图…`
        }
      />
      {images.length > 0 && (
        <>
          <div className="flex gap-3 overflow-x-auto p-1.5">
            {images.map((file, i) => (
              <Preview
                key={file.name}
                file={file}
                index={i + 1}
                disabled={busy}
                remove={() => {
                  setIssue(false);
                  inbox.setImages(images.filter((f) => f !== file));
                }}
              />
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            <Trans>
              请遮挡敏感信息。发送后，图片会缓存在本机，可在存储管理中清理。
            </Trans>
          </p>
        </>
      )}
      {issue && (
        <p role="alert" className="text-sm text-destructive">
          <Trans>请添加可打开的图片，最多 5 张，每张不超过 10 MB。</Trans>
        </p>
      )}
      {inbox.error && (
        <p role="alert" className="text-sm text-destructive">
          {inbox.error === "storage" ? (
            <Trans>无法保存本机会话，消息未发送。请检查存储权限。</Trans>
          ) : inbox.error === "upload" ? (
            <Trans>图片上传失败，消息未发送。请稍后重试。</Trans>
          ) : (
            <Trans>无法确认送达，请先查看对话记录再重试。</Trans>
          )}
        </p>
      )}
      <div className="flex items-center gap-3">
        <Input
          type="file"
          ref={picker}
          accept={imageTypes}
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            if (files.length) void add(files);
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={busy || images.length >= maxImages}
          onClick={() => picker.current?.click()}
        >
          <PlusIcon />
          <Trans>添加图片</Trans>
        </Button>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {inbox.text.length} / {messageLimit}
        </span>
        <Button
          disabled={busy || (!inbox.text.trim() && !images.length)}
          onClick={() => void inbox.send()}
        >
          {sending ? t`发送中…` : action}
        </Button>
      </div>
    </div>
  );
}

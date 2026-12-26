import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { EllipsisIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ListeningManagement } from "@/hooks/use-listening-management";
import type { BatchChapter_Serialize } from "@/lib/bindings";

export function QueueChapterActions({
  management,
  item,
  title,
  active,
  successor,
}: {
  management: ListeningManagement;
  item: BatchChapter_Serialize;
  title: string;
  active: boolean;
  successor?: string;
}) {
  const { t } = useLingui();
  if (item.stage === "completed" || item.stage === "reused") return null;
  const failed = item.stage === "failed";
  function action(
    value: "next" | "now" | "remove" | "skip" | "retry",
    label: string,
  ) {
    return (
      <DropdownMenuItem
        data-action={value}
        disabled={management.busy}
        onClick={async () => {
          await management.act(item.chapterId, value);
        }}
      >
        {label}
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            className="mr-1 shrink-0 text-muted-foreground"
            aria-label={t`队列操作 ${title}`}
            disabled={management.busy}
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max">
        {active ? (
          action("skip", t`跳过当前章`)
        ) : (
          <>
            {failed ? (
              <>
                {action("retry", t`重试生成`)}
                {successor && management.libraryReady && (
                  <DropdownMenuItem
                    data-action="skip-failed"
                    disabled={management.busy}
                    onClick={async () => {
                      await management.act(successor, "play");
                    }}
                  >
                    {management.playable.has(successor)
                      ? t`跳过并播放下一章`
                      : t`跳过并生成播放下一章`}
                  </DropdownMenuItem>
                )}
              </>
            ) : (
              <>
                {action("next", t`下一章生成`)}
                {action("now", t`立即优先生成`)}
              </>
            )}
            <DropdownMenuSeparator />
            {action("remove", t`从队列移除`)}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function QueueClear({
  management,
}: {
  management: ListeningManagement;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming)
    return (
      <Button
        size="xs"
        variant="ghost"
        disabled={management.busy}
        onClick={() => setConfirming(true)}
      >
        <Trans>清空未完成</Trans>
      </Button>
    );
  return (
    <div className="flex w-full flex-wrap items-center justify-end gap-1 text-xs">
      <span className="mr-auto text-muted-foreground">
        <Trans>移除未完成章节，保留已有录音。</Trans>
      </span>
      <Button
        size="xs"
        variant="ghost"
        disabled={management.busy}
        onClick={() => setConfirming(false)}
      >
        <Trans>取消</Trans>
      </Button>
      <Button
        size="xs"
        variant="destructive"
        disabled={management.busy}
        onClick={async () => {
          if (await management.act("", "clear")) setConfirming(false);
        }}
      >
        <Trans>确认清空</Trans>
      </Button>
    </div>
  );
}

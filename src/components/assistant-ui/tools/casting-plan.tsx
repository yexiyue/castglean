import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
  CollapsibleContent,
  CollapsibleRoot,
  CollapsibleTrigger,
} from "@/components/assistant-ui/elements/collapsible-root";
import { ShimmerLabel } from "@/components/assistant-ui/elements/surfaces";
import {
  type TodoItem,
  TodoList,
  type TodoStatus,
} from "@/components/assistant-ui/elements/todo-list";
import { ChevronRightIcon } from "@/components/icons";
import type { CastingProgress } from "@/lib/bindings";

function terminalTodoStatus(status?: string): TodoStatus | undefined {
  switch (status) {
    case "failed":
    case "interrupted":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return undefined;
  }
}

export function CastingPlan({
  status,
  progress,
  published,
  awaiting,
}: {
  status?: string;
  progress?: CastingProgress;
  published: boolean;
  awaiting: boolean;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const terminal = terminalTodoStatus(status);
  const unfinished: TodoStatus =
    terminal ?? (status === "running" ? "active" : "pending");
  const prepared = published || Boolean(awaiting || progress);
  const items: TodoItem[] = [
    {
      id: "prepare",
      text: t({
        message: "整理角色和候选音色",
        comment:
          "First step of a casting job, before an optional preview approval.",
      }),
      status: prepared ? "done" : unfinished,
    },
  ];

  if (awaiting || progress) {
    items.push({
      id: "approve",
      text: t({
        message: "确认试听方案",
        comment:
          "Casting step that requires the user to approve the voice preview list.",
      }),
      status: awaiting ? "waiting" : "done",
    });
    const previewCount = progress
      ? t({
          message: `已处理 ${progress.finished}/${progress.total} 条试听`,
          comment:
            "Completed preview attempts, including failed attempts, out of approved previews.",
        })
      : undefined;
    const previewFailure =
      progress && progress.failed > 0
        ? t`${progress.failed} 条试听未能生成`
        : undefined;
    const previewDetails = [previewCount, previewFailure]
      .filter(Boolean)
      .join(" · ");
    let previewStatus: TodoStatus = "pending";
    if (progress) {
      previewStatus = unfinished;
      if (progress.finished === progress.total) {
        previewStatus =
          progress.total > 0 && progress.failed === progress.total
            ? "failed"
            : "done";
      }
    }
    items.push({
      id: "preview",
      text: t({
        message: "生成试听",
        comment:
          "Casting checklist step for synthesizing approved voice samples.",
      }),
      status: previewStatus,
      description: previewDetails,
      reason: previewDetails,
    });
  }

  let publishStatus: TodoStatus = "pending";
  if (published) {
    publishStatus = "done";
  } else if (!awaiting && progress && progress.finished === progress.total) {
    publishStatus = unfinished;
  }
  items.push({
    id: "publish",
    text: t({
      message: "保存选角建议",
      comment:
        "Last casting step, completed after the host publishes the recommendation.",
    }),
    status: publishStatus,
  });
  const current = items.find(
    (item) => item.status === "waiting" || item.status === "active",
  );
  function planLabel(): string {
    if (awaiting) {
      return t({
        message: "等待确认试听方案",
        comment:
          "Collapsed casting checklist label prompting preview approval.",
      });
    }
    if (status === "cancelling") return t`正在停止`;
    if (published) {
      return t({
        message: "选角建议已保存",
        comment: "Collapsed casting checklist after publication.",
      });
    }
    if (terminal === "cancelled") {
      return t({
        message: "选角已取消",
        comment: "Collapsed casting checklist for a cancelled job.",
      });
    }
    if (terminal === "failed") {
      return t({
        message: "选角未完成",
        comment: "Collapsed casting checklist for a failed or interrupted job.",
      });
    }
    if (current?.id === "preview") return t`正在生成试听`;
    if (current?.id === "publish") return t`正在整理选角建议`;
    return current?.text ?? t`工程选角建议`;
  }

  return (
    <CollapsibleRoot
      open={open}
      onOpenChange={setOpen}
      data-slot="casting-plan"
      className="min-w-0"
    >
      <CollapsibleTrigger className="group/casting flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-start text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-ring">
        <ChevronRightIcon
          aria-hidden
          className="size-3 shrink-0 group-aria-expanded/casting:rotate-90"
        />
        <span className="min-w-0 flex-1 wrap-break-word">
          <ShimmerLabel
            active={status === "running" && !published && !awaiting}
            className="whitespace-normal"
          >
            {planLabel()}
          </ShimmerLabel>
        </span>
        {progress && (
          <span className="shrink-0 tabular-nums">
            {progress.finished}/{progress.total}
          </span>
        )}
      </CollapsibleTrigger>
      {!open && progress && progress.failed > 0 && (
        <p className="ps-2 text-xs text-warning-foreground">
          {t`${progress.failed} 条试听未能生成`}
        </p>
      )}
      <CollapsibleContent keepMounted className="ps-2 pt-2 pb-1">
        <TodoList items={items} hideHeader />
      </CollapsibleContent>
    </CollapsibleRoot>
  );
}

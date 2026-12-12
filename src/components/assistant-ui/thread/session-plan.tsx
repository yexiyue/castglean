import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useRef } from "react";
import { ShimmerLabel } from "@/components/assistant-ui/elements/surfaces";
import type {
  TodoItem,
  TodoStatus,
} from "@/components/assistant-ui/elements/todo-list";
import {
  ArrowRightIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CircleXIcon,
  ListTreeIcon,
  LoaderCircleIcon,
  PauseIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { StatusCapsule } from "./status-capsule";

function PlanStatusIcon({ status }: { status: TodoStatus }) {
  if (status === "done") {
    return (
      <CircleCheckIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
      />
    );
  }
  if (status === "active") {
    return (
      <ArrowRightIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-foreground"
      />
    );
  }
  if (status === "failed") {
    return (
      <CircleXIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-destructive"
      />
    );
  }
  if (status === "cancelled") {
    return (
      <CircleMinusIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70"
      />
    );
  }
  if (status === "waiting") {
    return (
      <PauseIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="mt-1 size-3 shrink-0 rounded-full border border-muted-foreground/50"
    />
  );
}

function PlanItems({ items }: { items: TodoItem[] }) {
  const { t } = useLingui();
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    list.current
      ?.querySelector('[data-status="active"]')
      ?.scrollIntoView({ block: "nearest" });
  }, []);
  const statusLabels: Record<TodoStatus, string> = {
    pending: t`待执行`,
    active: t`进行中`,
    waiting: t`等待确认`,
    done: t`已完成`,
    failed: t`失败`,
    cancelled: t`已取消`,
  };
  return (
    <section data-status-section="plan" className="min-w-0">
      <ul ref={list} className="flex flex-col">
        {items.map((item) => {
          const detail =
            item.status === "failed" ? item.reason : item.description;
          return (
            <li
              key={item.id}
              data-status={item.status}
              className="flex min-h-8 items-start gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/60"
            >
              <PlanStatusIcon status={item.status} />
              <span className="sr-only">{statusLabels[item.status]}</span>
              <div className="min-w-0 flex-1 leading-5 wrap-break-word">
                <span
                  title={item.text}
                  className={cn(
                    item.status === "done" || item.status === "cancelled"
                      ? "text-muted-foreground line-through"
                      : item.status === "failed"
                        ? "text-destructive"
                        : item.status === "active"
                          ? "font-medium text-foreground"
                          : "text-foreground",
                  )}
                >
                  {item.text}
                </span>
                {detail ? (
                  <p className="text-xs leading-4 wrap-break-word text-muted-foreground">
                    {detail}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SessionPlan({ items }: { items?: TodoItem[] }) {
  const { t } = useLingui();
  if (!items?.length) return null;
  const done = items.filter((item) => item.status === "done").length;
  const total = items.filter((item) => item.status !== "cancelled").length;
  const active = items.some((item) => item.status === "active");
  const complete = total > 0 && done === total;
  const label = active ? t`处理中` : complete ? t`已完成` : t`待处理`;
  return (
    <StatusCapsule
      id="todo"
      icon={
        active ? (
          <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
        ) : complete ? (
          <CircleCheckIcon />
        ) : (
          <ListTreeIcon />
        )
      }
      label={active ? <ShimmerLabel>{label}</ShimmerLabel> : label}
      secondary={`${done}/${total || items.length}`}
      title={t`当前计划`}
      popoverTitle={t`当前计划`}
    >
      <PlanItems items={items} />
    </StatusCapsule>
  );
}

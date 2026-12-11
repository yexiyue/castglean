import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useRef } from "react";
import {
  TodoList,
  type TodoItem,
} from "@/components/assistant-ui/elements/todo-list";
import { ListTreeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

function PlanItems({ items }: { items: TodoItem[] }) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current
      ?.querySelector('[data-status="active"]')
      ?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={list} className="max-h-[min(55dvh,24rem)] overflow-y-auto">
      <TodoList items={items} hideHeader />
    </div>
  );
}

export function SessionPlan({ items }: { items?: TodoItem[] }) {
  const { t } = useLingui();
  if (!items?.length) return null;
  const done = items.filter((item) => item.status === "done").length;
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="xs" />}
        className="self-start text-muted-foreground"
      >
        <ListTreeIcon />
        {t`计划`}{" "}
        <span className="tabular-nums">
          {done}/{items.length}
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" side="top">
        <PopoverTitle>{t`当前计划`}</PopoverTitle>
        <PlanItems items={items} />
      </PopoverContent>
    </Popover>
  );
}

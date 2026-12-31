import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { MotionConfig, Reorder, useDragControls } from "motion/react";
import { type PointerEventHandler, useId, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  GripVerticalIcon,
} from "@/components/icons";
import { ModelLogo } from "@/components/models/model-logo";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  ModelEntry,
  SpeechModelKey,
  SpeechModelRow_Serialize as SpeechModelRow,
} from "@/lib/bindings";
import {
  formatBytes,
  missingBytes,
  resourceLabel,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";
import { cn } from "@/lib/utils";

export type SpeechOrderRow = SpeechModelRow & { id: string; entry: ModelEntry };

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);
const keyOf = ({ backend, model }: SpeechModelRow): SpeechModelKey => ({
  backend,
  model,
});

/** 一行的依据：阻碍原因、设备、验证情况与起播耗时，以间隔点连接。 */
function ModelFacts({
  row,
  languageLabel,
}: {
  row: SpeechOrderRow;
  languageLabel: string;
}) {
  const { t } = useLingui();
  const facts: string[] = [];
  const missing = missingBytes(row.entry.resource);
  for (const blocker of row.blockers) {
    switch (blocker) {
      case "not_ready":
        facts.push(
          variantOf(row.entry.resource) === "Missing" &&
            missing != null &&
            missing > 0
            ? t`需下载 ${formatBytes(missing)}`
            : t(resourceLabel(row.entry.resource)),
        );
        break;
      case "device":
        facts.push(t`本机没有可用的计算设备`);
        break;
      case "language":
        facts.push(t`不适用于${languageLabel}书籍`);
        break;
      case "memory":
        facts.push(t`内存条件暂不满足`);
        break;
    }
  }
  if (row.device) facts.push(synthesisDeviceLabel(row.device));
  if (row.automatic) {
    facts.push(row.verified ? t`兼容性已验证` : t`兼容性未验证`);
    if (row.entry.capabilities.narration_style) facts.push(t`支持朗读语气`);
    if (row.startupMs != null)
      facts.push(t`起播 ${(row.startupMs / 1000).toFixed(1)} 秒`);
  } else if (
    row.verified &&
    row.blockers.length === 1 &&
    row.blockers[0] === "not_ready"
  ) {
    facts.push(t`兼容性已验证，准备后可自动使用`);
  }
  return (
    <p className="text-xs leading-5 wrap-anywhere text-muted-foreground tabular-nums">
      {facts.join(" · ")}
    </p>
  );
}

function OrderGrip({
  onPointerDown,
}: {
  onPointerDown?: PointerEventHandler<HTMLSpanElement>;
}) {
  return (
    <span
      aria-hidden="true"
      onPointerDown={onPointerDown}
      className={cn(
        "flex shrink-0 p-1 text-muted-foreground",
        onPointerDown
          ? "cursor-grab touch-none hover:text-foreground active:cursor-grabbing"
          : "cursor-default opacity-40",
      )}
    >
      <GripVerticalIcon className="size-4" />
    </span>
  );
}

function OrderRow({
  row,
  index,
  count,
  locked,
  languageLabel,
  hintId,
  onPlace,
}: {
  row: SpeechOrderRow;
  index: number;
  count: number;
  locked: boolean;
  languageLabel: string;
  hintId: string;
  /** 把这一行移到 `to`（列表里的目标位次）。 */
  onPlace: (to: number) => void;
}) {
  const { t } = useLingui();
  const controls = useDragControls();
  const name = row.entry.name;
  return (
    <Reorder.Item
      value={row.id}
      dragListener={false}
      dragControls={controls}
      aria-describedby={hintId}
      className="flex items-center gap-3 border-b border-border py-2 pr-1 outline-none last:border-b-0 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <OrderGrip
        onPointerDown={locked ? undefined : (event) => controls.start(event)}
      />
      <ModelLogo backend={row.backend} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={name}>
          {name}
        </p>
        <ModelFacts row={row} languageLabel={languageLabel} />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t`「${name}」的排序操作`}
            />
          }
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={locked || index === 0}
            onClick={() => onPlace(index - 1)}
          >
            <ArrowUpIcon data-icon="inline-start" />
            <Trans comment="把模型在自动选择顺序里上移一位">上移</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={locked || index === count - 1}
            onClick={() => onPlace(index + 1)}
          >
            <ArrowDownIcon data-icon="inline-start" />
            <Trans comment="把模型在自动选择顺序里下移一位">下移</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={locked || index === 0}
            onClick={() => onPlace(0)}
          >
            <ArrowUpToLineIcon data-icon="inline-start" />
            <Trans comment="把模型移到自动选择顺序的最前面">置顶</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            render={<Link to="/models" search={{ model: row.id }} />}
          >
            <ExternalLinkIcon data-icon="inline-start" />
            <Trans comment="到模型中心查看该模型">在模型中心查看</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </Reorder.Item>
  );
}

/**
 * 自动选择朗读模型的顺序。参与自动选择的模型可以拖动手柄或用行菜单调整；
 * 调整后保存整个参与列表，其余模型按原因列在后方。
 */
export function SpeechModelOrder({
  rows,
  disabled,
  languageLabel,
  onSave,
}: {
  rows: SpeechOrderRow[];
  /** 语言或目录刚变化、读取中：沿用旧列表，暂不允许调整。 */
  disabled: boolean;
  languageLabel: string;
  /** 传完整顺序保存，传空恢复自动排序；失败时抛出。 */
  onSave: (order: SpeechModelKey[]) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const hintId = useId();
  const automatic = rows.filter((row) => row.automatic);
  const source = automatic.map((row) => row.id);
  const inactive = rows.filter((row) => !row.automatic);
  const byId = new Map(automatic.map((row) => [row.id, row]));
  const [pending, setPending] = useState<string[] | null>(null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const locked = disabled || saving;
  // 新结果到达后丢弃过期的草稿；与当前顺序一致的草稿也不再需要。
  const ids = pending && !sameIds(pending, source) ? pending : source;
  const shown = ids.flatMap((id) => byId.get(id) ?? []);

  async function persist() {
    const next = pendingRef.current;
    if (!next || sameIds(next, source)) {
      setPending(null);
      return;
    }
    setSaving(true);
    setFailed(false);
    try {
      await onSave(
        next.flatMap((id) => {
          const row = byId.get(id);
          return row ? [keyOf(row)] : [];
        }),
      );
      const moved = next.find((id, index) => source[index] !== id);
      if (moved)
        setNotice(
          t({
            comment: "读屏播报：模型在顺序里的新位置",
            message: `${byId.get(moved)?.entry.name ?? ""} 已移到第 ${next.indexOf(moved) + 1} 位`,
          }),
        );
      setPending(null);
    } catch {
      setPending(null);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  /** 拖动的每一步都会调用：先记下草稿，停顿片刻后再保存。 */
  function apply(next: string[]) {
    if (locked || sameIds(next, ids)) return;
    setPending(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void persist();
    }, 350);
  }
  function place(from: number, to: number) {
    if (locked || from === to) return;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    if (timer.current) clearTimeout(timer.current);
    pendingRef.current = next;
    setPending(next);
    void persist();
  }

  return (
    <div className="flex flex-col gap-1">
      <p id={hintId} className="sr-only">
        <Trans>按空格选中，用上下键移动。行尾菜单也可调整顺序。</Trans>
      </p>
      <p role="status" aria-live="polite" className="sr-only">
        {notice}
      </p>
      <MotionConfig reducedMotion="user">
        <Reorder.Group
          axis="y"
          values={ids}
          onReorder={(next) => apply(next)}
          aria-label={t`自动选择顺序`}
          aria-busy={locked || undefined}
          className="flex flex-col"
        >
          {shown.map((row, index) => (
            <OrderRow
              key={row.id}
              row={row}
              index={index}
              count={shown.length}
              locked={locked}
              languageLabel={languageLabel}
              hintId={hintId}
              onPlace={(to) => place(index, to)}
            />
          ))}
        </Reorder.Group>
      </MotionConfig>
      {failed && (
        <p role="status" className="text-sm text-destructive">
          <Trans>顺序未能保存，已恢复为调整前的顺序，请重试。</Trans>
        </p>
      )}
      {inactive.length > 0 && (
        <div className="mt-4 flex flex-col gap-1">
          <h4 className="text-xs font-medium text-muted-foreground">
            <Trans comment="暂不参与自动选择的模型分组">尚不参与自动选择</Trans>
          </h4>
          <ul className="flex flex-col">
            {inactive.map((row) => (
              <li
                key={row.id}
                className="flex items-center gap-3 border-b border-border py-2 pr-1 last:border-b-0"
              >
                <OrderGrip />
                <ModelLogo backend={row.backend} size="sm" />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-sm font-medium"
                    title={row.entry.name}
                  >
                    {row.entry.name}
                  </p>
                  <ModelFacts row={row} languageLabel={languageLabel} />
                </div>
                {row.blockers.includes("not_ready") && (
                  <Link
                    to="/models"
                    search={{ model: row.id }}
                    className={buttonVariants({
                      size: "xs",
                      variant: "outline",
                    })}
                  >
                    {variantOf(row.entry.resource) === "Missing" ? (
                      <Trans comment="到模型中心准备该模型的资源">
                        前往准备
                      </Trans>
                    ) : (
                      <Trans>查看详情</Trans>
                    )}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

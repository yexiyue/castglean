import { Trans, useLingui } from "@lingui/react/macro";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  FileTextIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { FilePreview } from "@/lib/bindings";
import {
  extractSingleLineExcerpt,
  formatSamplePreview,
  hasGarbledSamples,
} from "@/lib/import-helpers";
import { formatBytes } from "@/lib/models";
import { cn } from "@/lib/utils";

export type ImportRowStatus = "queued" | "importing" | "done" | "failed";

export interface CompletedFileItem {
  id: string;
  filename: string;
  bytes: number;
  encoding: string;
}

export interface ImportFileRowProps {
  formId: string;
  file?: FilePreview;
  completed?: CompletedFileItem;
  index: number;
  total: number;
  pendingIndex?: number;
  pendingTotal?: number;
  split: boolean;
  status: ImportRowStatus;
  batchRunning?: boolean;
  expanded: boolean;
  busy: boolean;
  locked: boolean;
  hostPending: boolean;
  allMatchEncoding: boolean;
  errorMessage: string | null;
  retryUnconfirmed: boolean;
  onExpandedChange: (open: boolean) => void;
  onMove: (from: number, to: number) => void;
  onChangeEncoding: (file: FilePreview, encoding: string) => void;
  onApplyEncodingToAll: (encoding: string) => void;
  onRemove: (file: FilePreview, origin: HTMLElement | null) => void;
}

export function ImportFileRow({
  formId,
  file,
  completed,
  index,
  total,
  pendingIndex = 0,
  pendingTotal = 0,
  split,
  status,
  batchRunning = false,
  expanded,
  busy,
  locked,
  hostPending,
  allMatchEncoding,
  errorMessage,
  retryUnconfirmed,
  onExpandedChange,
  onMove,
  onChangeEncoding,
  onApplyEncodingToAll,
  onRemove,
}: ImportFileRowProps) {
  const { t } = useLingui();

  if (status === "done" || !file) {
    const item = completed ?? file;
    if (!item) return null;
    return (
      <li
        data-import-row-status="done"
        className="flex items-center gap-3 px-4 py-3 text-muted-foreground"
      >
        <div className="flex w-5 shrink-0 justify-center">
          <CircleCheckIcon
            aria-hidden="true"
            className="size-4 text-foreground/75"
          />
        </div>
        <div className="min-w-0 flex-1 pl-5">
          <p
            data-import-filename=""
            className="text-sm leading-snug font-medium wrap-anywhere text-foreground/80"
          >
            {item.filename}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="tabular-nums">{formatBytes(item.bytes)}</span>
            <span aria-hidden="true">·</span>
            <span className="uppercase">{item.encoding}</span>
          </div>
        </div>
        <span className="shrink-0 text-xs font-medium text-muted-foreground">
          <Trans>已导入</Trans>
        </span>
      </li>
    );
  }

  const garbled = hasGarbledSamples(file.samples);
  const excerpt = extractSingleLineExcerpt(file.samples);
  const encodingLabel = file.encoding.toUpperCase();
  const sampleLabels = [t`开头`, t`中间`, t`末尾`];
  const errorId = `${formId}-file-${index}-error`;
  const active = status === "importing";
  const canReorder = !batchRunning && status === "queued" && pendingTotal > 1;
  const showControls = !batchRunning && status !== "importing";

  return (
    <li
      data-import-row-status={status}
      className={cn(
        "group/file-row px-4 py-3 transition-colors",
        active && "bg-muted/40",
        status === "failed" && "bg-destructive/[0.03]",
      )}
    >
      <Collapsible open={expanded} onOpenChange={onExpandedChange}>
        <div className="flex items-start gap-3">
          <div className="flex w-5 shrink-0 justify-center pt-0.5">
            {active ? (
              <LoaderCircleIcon
                aria-hidden="true"
                className="size-4 text-foreground motion-safe:animate-spin"
              />
            ) : status === "failed" ? (
              <TriangleAlertIcon
                aria-hidden="true"
                className="size-4 text-destructive"
              />
            ) : total > 1 ? (
              <span className="text-xs font-medium text-muted-foreground tabular-nums">
                {index + 1}
              </span>
            ) : (
              <FileTextIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground"
              />
            )}
          </div>
          <CollapsibleTrigger
            render={
              <PlainButton
                type="button"
                aria-label={file.filename}
                className="group/toggle min-w-0 flex-1 text-left outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
              />
            }
          >
            <span className="inline-flex max-w-full items-start gap-1.5">
              <ChevronRightIcon
                aria-hidden="true"
                className={cn(
                  "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-160 motion-reduce:transition-none",
                  expanded && "rotate-90",
                )}
              />
              {/* 确认导入前要看全文件名：长名换行，不截断。 */}
              <span
                data-import-filename=""
                className="text-sm leading-snug font-medium wrap-anywhere text-foreground group-hover/toggle:underline group-hover/toggle:underline-offset-4"
              >
                {file.filename}
              </span>
            </span>
            {expanded ? (
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-xs text-muted-foreground">
                <span className="tabular-nums">{formatBytes(file.bytes)}</span>
                {garbled && (
                  <Badge variant="warning">
                    <TriangleAlertIcon data-icon="inline-start" />
                    <Trans>疑似乱码</Trans>
                  </Badge>
                )}
                {file.samplesOverlap && (
                  <span>
                    <Trans>预览片段在原文中有重叠。</Trans>
                  </span>
                )}
              </span>
            ) : (
              <span className="mt-1 flex min-w-0 items-center gap-1.5 pl-5 text-xs text-muted-foreground">
                <span className="shrink-0 tabular-nums">
                  {formatBytes(file.bytes)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs leading-none font-medium text-muted-foreground uppercase">
                  {file.encoding}
                </span>
                {garbled && (
                  <Badge variant="warning">
                    <TriangleAlertIcon data-icon="inline-start" />
                    <Trans>疑似乱码</Trans>
                  </Badge>
                )}
                {!active && !errorMessage && !garbled && excerpt && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="line-clamp-1 min-w-0 wrap-anywhere text-muted-foreground/85">
                      {excerpt}
                    </span>
                  </>
                )}
              </span>
            )}
          </CollapsibleTrigger>
          <div className="flex shrink-0 items-center gap-1">
            {active && (
              <span className="px-1 text-xs font-medium text-foreground">
                <Trans>正在导入…</Trans>
              </span>
            )}
            {batchRunning && status === "queued" && (
              <span className="px-1 text-xs text-muted-foreground">
                <Trans>待导入</Trans>
              </span>
            )}
            {!active && errorMessage && (
              <span className="px-1 text-xs font-medium text-destructive">
                <Trans>未完成</Trans>
              </span>
            )}
            {canReorder && (
              <div className="flex items-center">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        data-move-up={file.id}
                        className="text-muted-foreground/75 hover:text-foreground"
                        aria-label={t`将 ${file.filename} 上移一位`}
                        disabled={busy || hostPending || pendingIndex === 0}
                        onClick={() => onMove(pendingIndex, pendingIndex - 1)}
                      />
                    }
                  >
                    <ArrowUpIcon />
                  </TooltipTrigger>
                  <TooltipContent>
                    <Trans>上移一位</Trans>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        data-move-down={file.id}
                        className="text-muted-foreground/75 hover:text-foreground"
                        aria-label={t`将 ${file.filename} 下移一位`}
                        disabled={
                          busy || hostPending || pendingIndex === pendingTotal - 1
                        }
                        onClick={() => onMove(pendingIndex, pendingIndex + 1)}
                      />
                    }
                  >
                    <ArrowDownIcon />
                  </TooltipTrigger>
                  <TooltipContent>
                    <Trans>下移一位</Trans>
                  </TooltipContent>
                </Tooltip>
              </div>
            )}
            {showControls && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground/75 hover:text-foreground"
                      aria-label={t`移除 ${file.filename}`}
                      disabled={busy || locked}
                      onClick={(event) => onRemove(file, event.currentTarget)}
                    />
                  }
                >
                  <XIcon />
                </TooltipTrigger>
                <TooltipContent>
                  <Trans comment="移除尚未导入的 TXT">移除</Trans>
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
        {/* 文件级失败始终可见，不因手动折叠而被隐藏。 */}
        {errorMessage && (
          <p
            id={errorId}
            role="alert"
            className="mt-2 pl-8 text-xs leading-relaxed text-destructive"
          >
            {errorMessage}
            {retryUnconfirmed && (
              <>
                {" "}
                <Trans>
                  请重试以确认上次导入结果；确认前不能更改编码或移除文件。
                </Trans>
              </>
            )}
          </p>
        )}
        <CollapsibleContent className="mt-3 pl-8">
          <div
            className={cn(
              "flex flex-col gap-3 rounded-lg border p-3.5",
              garbled
                ? "border-warning-foreground/20 bg-warning/25 dark:bg-warning/15"
                : "border-border/70 bg-muted/30",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
              <span className="text-xs text-muted-foreground">
                {split ? (
                  <Trans>
                    编码预览（如出现乱码请切换编码，导入后自动分章）
                  </Trans>
                ) : (
                  <Trans>编码预览（如出现乱码请切换编码）</Trans>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <NativeSelect
                  size="sm"
                  aria-label={t`${file.filename} 的 TXT 字符编码`}
                  aria-invalid={Boolean(errorMessage)}
                  aria-describedby={errorMessage ? errorId : undefined}
                  value={file.encoding}
                  disabled={busy || locked}
                  onChange={(event) =>
                    onChangeEncoding(file, event.target.value)
                  }
                >
                  <NativeSelectOption value="utf-8">UTF-8</NativeSelectOption>
                  <NativeSelectOption value="gb18030">
                    GB18030
                  </NativeSelectOption>
                  <NativeSelectOption value="gbk">GBK</NativeSelectOption>
                </NativeSelect>
                {pendingTotal > 1 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-label={t`将 ${encodingLabel} 应用到全部文件`}
                    disabled={busy || hostPending || allMatchEncoding}
                    onClick={() => onApplyEncodingToAll(file.encoding)}
                  >
                    <Trans>应用到全部</Trans>
                  </Button>
                )}
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-3 md:gap-0 md:divide-x md:divide-border/60">
              {file.samples.map((text, sample) => (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: 固定的首中尾编码预览。
                  key={`${file.id}-${sample}`}
                  className="min-w-0 md:px-3.5 md:first:pl-0 md:last:pr-0"
                >
                  <p
                    id={`${formId}-sample-${index}-${sample}`}
                    className="mb-1.5 text-xs font-medium text-muted-foreground"
                  >
                    {sampleLabels[sample]}
                  </p>
                  <section
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: 允许纯键盘用户滚动较长的编码样本。
                    tabIndex={0}
                    aria-labelledby={`${formId}-sample-${index}-${sample}`}
                    className="max-h-28 overflow-auto outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <pre className="font-sans text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-foreground/90">
                      {formatSamplePreview(text)}
                    </pre>
                  </section>
                </div>
              ))}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

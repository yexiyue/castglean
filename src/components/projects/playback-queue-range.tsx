import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ListeningManagement } from "@/hooks/use-listening-management";
import type { QueueWorkspace } from "@/hooks/use-playback-queue";
import type { ListeningBatch_Serialize } from "@/lib/bindings";

type Chapters = QueueWorkspace["chapters"];
type Batch = ListeningBatch_Serialize;

// The editor uses 1-based directory positions. Only stable IDs go to the host.
export function nextQueuePosition(chapters: Chapters, batch: Batch) {
  const tail = batch.chapters.at(-1)?.chapterId;
  const at = chapters.findIndex((chapter) => chapter.id === tail);
  return at >= 0 && at + 1 < chapters.length ? at + 2 : undefined;
}

type Span = { count: string } | { end: string };

export function queueRange(total: number, first: string, span: Span) {
  const start = Number(first);
  const validStart = Number.isInteger(start) && start >= 1 && start <= total;
  const remaining = validStart ? total - start + 1 : 0;
  const end =
    "end" in span
      ? span.end
      : validStart && span.count
        ? String(start + Number(span.count) - 1)
        : "";
  const count =
    "count" in span
      ? span.count
      : validStart && span.end
        ? String(Number(span.end) - start + 1)
        : "";
  const size = Number(count);
  const valid = Number.isInteger(size) && size >= 1 && size <= remaining;
  return { start, end, count, size, valid, remaining };
}

type RangeProps = {
  workspace: QueueWorkspace;
  management: ListeningManagement;
  batch?: Batch;
};

export function QueueRange(props: RangeProps) {
  const { management, batch } = props;
  const [expanded, setExpanded] = useState(Boolean(management.rangeStart));
  if (batch && !expanded)
    return (
      <Button
        size="xs"
        variant="outline"
        disabled={management.busy}
        aria-expanded={false}
        onClick={() => setExpanded(true)}
      >
        <Trans>追加章节</Trans>
      </Button>
    );
  return (
    <RangeEditor
      workspace={props.workspace}
      batch={batch}
      management={management}
      collapse={() => setExpanded(false)}
    />
  );
}

function RangeEditor({
  workspace,
  management,
  batch,
  collapse,
}: RangeProps & { collapse: () => void }) {
  const { t } = useLingui();
  const id = useId();
  const { chapters, settingsReady } = workspace;
  const [first, setFirst] = useState(() => {
    const next = batch && nextQueuePosition(chapters, batch);
    if (!management.rangeStart && next) return String(next);
    const id = management.rangeStart ?? workspace.chapterId;
    const index = chapters.findIndex((chapter) => chapter.id === id);
    return index < 0 ? "" : String(index + 1);
  });
  const [span, setSpan] = useState<Span>(() => ({
    count: String(Math.min(batch ? 5 : 3, chapters.length - Number(first) + 1)),
  }));
  const { start, end, count, size, valid, remaining } = queueRange(
    chapters.length,
    first,
    span,
  );
  const canSubmit = settingsReady && !management.busy && valid;
  const queued = useMemo(
    () => new Set(batch?.chapters.map((item) => item.chapterId)),
    [batch?.chapters],
  );
  const alreadyQueued =
    batch &&
    valid &&
    chapters
      .slice(start - 1, start - 1 + size)
      .every((chapter) => queued.has(chapter.id));
  const from = chapters[start - 1]?.title;
  const to = chapters[Number(end) - 1]?.title;
  const inputClass = "h-7 rounded-md px-1.5 tabular-nums";
  async function submit(action: "prepare" | "listen" | "append") {
    if (!canSubmit || (action === "append" && alreadyQueued)) return;
    if (await management.act(chapters[start - 1].id, action, size)) {
      collapse();
    }
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-xs">
      <div className="grid grid-cols-3 gap-2">
        <FieldLabel htmlFor={`${id}-start`} className="grid min-w-0 gap-1">
          <Trans>起始章</Trans>
          <Input
            id={`${id}-start`}
            className={inputClass}
            type="number"
            min={1}
            max={chapters.length}
            value={first}
            aria-invalid={!remaining}
            onChange={(event) => setFirst(event.target.value)}
          />
        </FieldLabel>
        <FieldLabel htmlFor={`${id}-end`} className="grid min-w-0 gap-1">
          <Trans>结束章</Trans>
          <Input
            id={`${id}-end`}
            className={inputClass}
            type="number"
            min={remaining ? start : 1}
            max={chapters.length}
            value={end}
            aria-invalid={!valid}
            onChange={(event) => setSpan({ end: event.target.value })}
          />
        </FieldLabel>
        <FieldLabel htmlFor={`${id}-count`} className="grid min-w-0 gap-1">
          <Trans>章数</Trans>
          <Input
            id={`${id}-count`}
            className={inputClass}
            type="number"
            min={1}
            max={remaining}
            value={count}
            aria-label={t`连续收听章数`}
            aria-invalid={!valid}
            onChange={(event) => setSpan({ count: event.target.value })}
          />
        </FieldLabel>
      </div>
      {valid ? (
        <div className="flex min-w-0 items-center gap-1 text-muted-foreground">
          <span className="min-w-0 truncate" title={from}>
            {from}
          </span>
          {size > 1 && (
            <>
              <span className="shrink-0">
                <Trans>至</Trans>
              </span>
              <span className="min-w-0 truncate" title={to}>
                {to}
              </span>
            </>
          )}
        </div>
      ) : (
        <span className="text-destructive">
          {remaining
            ? t`从本章起可选 1 至 ${remaining} 章`
            : t`起始章须在 1 至 ${chapters.length} 之间`}
        </span>
      )}
      {batch && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-muted-foreground">
            <Trans>追加章数</Trans>
          </span>
          {[5, 10, 20].map((n) => (
            <Button
              key={n}
              variant="outline"
              size="xs"
              disabled={n > remaining || management.busy}
              aria-pressed={size === n}
              onClick={() => setSpan({ count: String(n) })}
            >
              {n}
            </Button>
          ))}
        </div>
      )}
      {!settingsReady && (
        <p className="text-muted-foreground">
          <Trans>请先确认本书音频设置已保存。</Trans>
        </p>
      )}
      {alreadyQueued && (
        <p className="text-muted-foreground">
          <Trans>所选章节已在队列中。</Trans>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1">
        {batch && (
          <Button
            size="xs"
            variant="ghost"
            className="mr-auto"
            onClick={collapse}
          >
            <Trans>收起</Trans>
          </Button>
        )}
        {(!batch || batch.status === "finished") && (
          <Button
            size="sm"
            variant="outline"
            disabled={!canSubmit}
            onClick={() => submit("prepare")}
          >
            <Trans>仅生成</Trans>
          </Button>
        )}
        {batch && (
          <Button
            size="sm"
            variant="secondary"
            disabled={!canSubmit || alreadyQueued}
            onClick={() => submit("append")}
          >
            <Trans>加入队尾</Trans>
          </Button>
        )}
        <Button
          size="sm"
          variant={batch ? "outline" : "secondary"}
          disabled={!canSubmit}
          onClick={() => submit("listen")}
        >
          <Trans>生成并连播</Trans>
        </Button>
      </div>
    </div>
  );
}

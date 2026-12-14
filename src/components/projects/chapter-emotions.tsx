import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  LocateFixedIcon,
  XIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { EmotionView } from "@/hooks/use-chapter-emotions";
import { useModelResources } from "@/hooks/use-model-resources";
import type { ByteRange, PassageEmotion } from "@/lib/bindings";
import {
  emotionErrors,
  type EmotionFailure,
  emotionLabels,
} from "@/lib/chapter-emotions";
import { modelId } from "@/lib/models";

export function useEmotionLabels() {
  const { t, i18n } = useLingui();
  const join = (keys: string[]) =>
    keys
      .map((k) => emotionLabels[k] && i18n._(emotionLabels[k]))
      .filter(Boolean)
      .join(i18n.locale === "zh" ? "、" : ", ");
  const emotion = (row: PassageEmotion) =>
    join(row.labels.emotions) || t`情绪不明确`;
  const tone = (row: PassageEmotion) => join(row.labels.tones);
  return {
    emotion,
    tone,
    summary: (row: PassageEmotion) =>
      [...new Set([emotion(row), tone(row)])].filter(Boolean).join(" · "),
  };
}

function ModelLink() {
  const {
    entries: [model],
  } = useModelResources("analysis");
  return (
    <Link
      to="/models"
      search={{ model: model ? modelId(model) : undefined }}
      className="underline underline-offset-3"
    >
      <Trans>去模型中心</Trans>
    </Link>
  );
}

function EmotionErrorMessage({
  error,
  retry,
}: {
  error: EmotionFailure;
  retry: () => void;
}) {
  const { i18n } = useLingui();
  if (error === "read")
    return (
      <>
        <Trans>无法读取已保存的情绪结果。</Trans>{" "}
        <Button size="xs" variant="outline" onClick={retry}>
          <Trans>重试</Trans>
        </Button>
      </>
    );
  return (
    <>
      {i18n._(emotionErrors[error])}{" "}
      {error === "model_unavailable" && <ModelLink />}
    </>
  );
}

function EmotionStatus({ view }: { view: EmotionView }) {
  const { request } = view;
  if (!request) return null;
  const { progress, error, stop } = request;
  if (error)
    return (
      <div role="alert" className="text-xs leading-5 wrap-anywhere">
        <EmotionErrorMessage error={error} retry={view.retryRead} />
      </div>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
      <span role="status" className="text-muted-foreground tabular-nums">
        {stop === "pending" ? (
          <Trans>正在停止</Trans>
        ) : (
          <Trans>正在分析情绪…</Trans>
        )}
        {progress &&
          progress.total > 1 &&
          ` ${progress.completed} / ${progress.total}`}
      </span>
      <Button
        size="xs"
        variant="outline"
        onClick={view.stop}
        disabled={stop === "pending"}
      >
        <Trans>停止</Trans>
      </Button>
      {stop === "failed" && (
        <span role="alert">
          <Trans>未能停止情绪分析，可再次点击停止。</Trans>
        </span>
      )}
    </div>
  );
}

export function PassageEmotionSection({
  view,
  range,
}: {
  view: EmotionView;
  range: ByteRange;
}) {
  const { t } = useLingui();
  const labels = useEmotionLabels();
  const row = view.get(range);
  const selection =
    row?.selection ||
    (view.isTarget(range) && view.request?.target.kind === "selection");
  const targeted =
    view.isTarget(range) || view.request?.target.kind === "chapter";
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={t`片段情绪`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          <Trans>片段情绪</Trans>
        </h3>
        {(!targeted || !view.busy) && (
          <Button
            size="xs"
            variant="outline"
            disabled={view.busy}
            onClick={() =>
              void view.analyze(
                { kind: selection ? "selection" : "passage", range },
                !!row,
              )
            }
          >
            {row ? <Trans>重新分析情绪</Trans> : <Trans>分析情绪</Trans>}
          </Button>
        )}
      </div>
      {targeted ? <EmotionStatus view={view} /> : null}
      {row && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm wrap-anywhere">
          <dt className="text-muted-foreground">
            <Trans>情绪</Trans>
          </dt>
          <dd>{labels.emotion(row)}</dd>
          <dt className="text-muted-foreground">
            <Trans>基调</Trans>
          </dt>
          <dd>{labels.tone(row) || <Trans>基调不明确</Trans>}</dd>
        </dl>
      )}
    </section>
  );
}

const PAGE_SIZE = 5;

export function ChapterEmotionResults({
  view,
  title,
  onLocate,
}: {
  view: EmotionView;
  title: string;
  onLocate: (range: ByteRange) => void;
}) {
  const { t } = useLingui();
  const labels = useEmotionLabels();
  const [selectedPage, setPage] = useState(0);
  const rows = view.rows;
  const pending = view.request?.target.kind === "chapter";
  if (!view.expanded) {
    return rows?.length ? (
      <Button
        size="xs"
        variant="ghost"
        className="mb-1 self-start text-muted-foreground"
        onClick={view.expand}
      >
        <Trans>查看本章情绪</Trans>
        <span className="tabular-nums">{rows.length}</span>
      </Button>
    ) : null;
  }
  const page = Math.min(
    selectedPage,
    Math.max(0, Math.ceil((rows?.length ?? 0) / PAGE_SIZE) - 1),
  );
  const start = page * PAGE_SIZE;
  return (
    <section
      className="mb-2 flex min-w-0 flex-col gap-1 border-t pt-2 text-sm"
      aria-label={t`本章情绪`}
    >
      <div className="flex items-center gap-2">
        <h3 className="shrink-0 font-medium">
          <Trans>本章情绪</Trans>
        </h3>
        <span
          title={title}
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
        >
          {title}
        </span>
        {!(pending && view.busy) && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t`关闭情绪结果`}
            onClick={view.dismiss}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {pending && <EmotionStatus view={view} />}
      {rows?.length ? (
        <>
          <div className="max-h-36 overflow-y-auto">
            {rows.slice(start, start + PAGE_SIZE).map((row) => (
              <Button
                key={`${row.range.start}:${row.range.end}`}
                size="sm"
                variant="ghost"
                className="h-auto min-h-7 w-full justify-start text-left whitespace-normal"
                onClick={() => onLocate(row.range)}
              >
                <span className="min-w-12 shrink-0 text-xs text-muted-foreground tabular-nums">
                  <Trans>第 {row.line + 1} 行</Trans>
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {row.selection && (
                    <span className="mr-1 text-xs text-muted-foreground">
                      <Trans>选区</Trans>
                    </span>
                  )}
                  {labels.summary(row)}
                </span>
                <LocateFixedIcon className="text-muted-foreground" />
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <span role="status" className="flex-1 tabular-nums">
              {start + 1}–{Math.min(rows.length, start + PAGE_SIZE)} /{" "}
              {rows.length}
            </span>
            {rows.length > PAGE_SIZE && (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t`上一页`}
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeftIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t`下一页`}
                  disabled={start + PAGE_SIZE >= rows.length}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRightIcon />
                </Button>
              </>
            )}
          </div>
        </>
      ) : null}
      {!pending && !rows?.length && (
        <AppState compact anchored title={<Trans>没有可分析的正文。</Trans>} />
      )}
    </section>
  );
}

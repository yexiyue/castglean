import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useState } from "react";
import { InfoIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useModelResources } from "@/hooks/use-model-resources";
import type {
  ChapterAudioStatusView_Serialize as ChapterStatus,
  GenerationReport,
  StudioJob,
} from "@/lib/bindings";
import { generationSummary } from "@/lib/generation-report";
import { findModel, synthesisDeviceLabel } from "@/lib/models";

export function ElapsedTime({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!start || !Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor(now / 1000) - start);
  return (
    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

export function useStudioStage(job?: StudioJob) {
  const { t } = useLingui();
  if (job?.state === "Queued") return t`排队中`;
  if (job?.state === "Cancelling") return t`正在取消…`;
  switch (job?.stage) {
    case "segmenting":
      return t`正在断句`;
    case "analyzing_tone":
      return t`分析语气中 · Liudev`;
    case "designing":
      return t`正在设计音色`;
    case "downloading":
      return t`下载中`;
    case "loading":
      return t`准备模型中`;
    case "preparing_voice":
      return t`正在准备角色声音`;
    case "generating":
      return job.total > 1
        ? t`生成中 ${job.completed}/${job.total}`
        : t`生成音频中`;
    case "encoding":
      return t`正在保存试听`;
    default:
      return t`处理中`;
  }
}

function Details({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground"
            aria-label={t`生成详情`}
            title={t`生成详情`}
          />
        }
      >
        <InfoIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="max-h-[min(70vh,var(--available-height))] max-w-[calc(100vw-1.5rem)] overflow-y-auto p-3"
      >
        <PopoverTitle>
          <Trans>生成详情</Trans>
        </PopoverTitle>
        <dl className="flex flex-col gap-2 text-xs tabular-nums">{children}</dl>
      </PopoverContent>
    </Popover>
  );
}
function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right wrap-anywhere">{children}</dd>
    </div>
  );
}

function Segments({ count }: { count: number }) {
  return <Plural value={count} one="# 段" other="# 段" />;
}
function Sentences({ count }: { count: number }) {
  return <Plural value={count} one="# 句" other="# 句" />;
}

function Usage({
  reports,
  book = false,
  design = false,
}: {
  reports: GenerationReport[];
  book?: boolean;
  design?: boolean;
}) {
  const { t, i18n } = useLingui();
  if (!reports.length) return null;
  const sum = (
    field: Exclude<keyof GenerationReport, "toneSkip" | "rulesOnly">,
  ) => reports.reduce((total, r) => total + r[field], 0);
  const seconds = (ms: number) =>
    i18n.number(ms / 1000, {
      style: "unit",
      unit: "second",
      maximumFractionDigits: 2,
    });
  const reasons = {
    disabled: t`已关闭自动语气`,
    unsupported: t`模型不支持语气指令`,
    reference: t`使用参考音色`,
    missing_model: t`本地语气模型不可用`,
    no_annotation: t`无语气标注`,
  };
  const skips = new Set(
    reports.map((r) => r.toneSkip).filter((r) => r != null),
  );
  const predicted = sum("wetts");
  const fallback = sum("fallback");
  const classified = sum("classified");
  const directed = sum("directed");
  return (
    <>
      {book && (
        <>
          {predicted > 0 && (
            <Row label={t`WeTTS 预测`}>
              <Sentences count={predicted} />
            </Row>
          )}
          {fallback > 0 && (
            <Row label={t`回退到规则`}>
              <Sentences count={fallback} />
            </Row>
          )}
          {!predicted && !fallback && (
            <Row label={t`断句`}>
              {reports.every((r) => r.rulesOnly) ? t`仅用规则` : t`无需预测`}
            </Row>
          )}
          {classified > 0 && (
            <Row label={t`Liudev 语气分析`}>
              <Segments count={classified} />
            </Row>
          )}
          {sum("classificationFailed") > 0 && (
            <Row label={t`语气分析失败`}>
              <Plural
                value={sum("classificationFailed")}
                one="# 段保留原声"
                other="# 段保留原声"
              />
            </Row>
          )}
          {sum("annotated") > 0 && (
            <Row label={t`沿用章节标注`}>
              <Segments count={sum("annotated")} />
            </Row>
          )}
          {[...skips].map((reason) => (
            <Row key={reason} label={t`跳过自动语气`}>
              {reasons[reason]}
            </Row>
          ))}
        </>
      )}
      {sum("explicit") > 0 && (
        <Row label={t`手动指定语气`}>
          <Segments count={sum("explicit")} />
        </Row>
      )}
      {(directed > 0 ||
        classified + sum("annotated") + sum("explicit") > 0) && (
        <Row label={t`传入语气指令`}>
          {directed ? <Segments count={directed} /> : t`无`}
        </Row>
      )}
      {sum("loadMs") > 0 && (
        <Row label={t`准备模型`}>{seconds(sum("loadMs"))}</Row>
      )}
      {sum("synthMs") > 0 && (
        <Row label={design ? t`设计耗时` : t`合成耗时`}>
          {seconds(sum("synthMs"))}
        </Row>
      )}
      {sum("audioMs") > 0 && (
        <Row label={t`生成音频时长`}>{seconds(sum("audioMs"))}</Row>
      )}
    </>
  );
}

export function StudioDetails({
  job,
  modelName,
}: {
  job: StudioJob;
  modelName?: string;
}) {
  const { t } = useLingui();
  const request = job.request;
  const design = request.kind === "design";
  const book = !design && !!request.book;
  const device = synthesisDeviceLabel(request.device);
  const name = modelName || (design ? request.engine : request.model);
  if (!job.report && job.state !== "Running" && job.state !== "Queued")
    return null;
  return (
    <Details>
      <Row label={design ? t`音色设计` : book ? t`书籍试听` : t`快速试听`}>
        {name.endsWith(` · ${device}`) ? name : `${name} · ${device}`}
      </Row>
      {!book && !design && (
        <Row label={t`断句与语气分析`}>{t`快速试听不启用`}</Row>
      )}
      {job.report && (
        <Usage reports={[job.report]} book={book} design={design} />
      )}
    </Details>
  );
}

export function ChapterDetails({ status }: { status: ChapterStatus }) {
  return (
    <Details>
      <ChapterUsage status={status} />
    </Details>
  );
}
function ChapterUsage({ status }: { status: ChapterStatus }) {
  const { t } = useLingui();
  const { entries } = useModelResources();
  const { run, units } = status;
  const { reports, models, unmeasured } = generationSummary(status);
  const current = units.find((u) => u.index === run.currentIndex);
  const name = (id: string) => findModel(entries, id)?.name ?? id;
  return (
    <>
      {current?.model && (
        <Row label={current.characterName || t`当前模型`}>
          {name(`${current.model.backend}/${current.model.model}`)} ·{" "}
          {synthesisDeviceLabel(current.model.device)}
        </Row>
      )}
      {run.inheritedUnits > 0 && (
        <Row label={t`沿用已有音频`}>
          <Segments count={run.inheritedUnits} />
        </Row>
      )}
      {[...models].map(([key, { id, device, count }]) => {
        return (
          <Row label={<Segments count={count} />} key={key}>
            {name(id)} · {synthesisDeviceLabel(device)}
          </Row>
        );
      })}
      {unmeasured > 0 && (
        <Row label={t`无详细记录`}>
          <Segments count={unmeasured} />
        </Row>
      )}
      {!current && !models.size && !run.inheritedUnits && (
        <div className="text-muted-foreground">{t`暂无已生成片段`}</div>
      )}
      <Usage reports={reports} book />
    </>
  );
}

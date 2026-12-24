import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  ChevronDownIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  TrashIcon,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  StatusIndicator,
  type StatusTone,
} from "@/components/ui/status-indicator";
import type { LlmConnection, LlmModel, ProbeKind } from "@/lib/bindings";
import { llmErrors } from "@/lib/llm";
import { compactTokens, LlmModelLabel } from "./llm-model-label";

export const probeKinds = ["connection", "tools", "structured"] as const;

const stepLabels = {
  connection: msg({ message: "连接", comment: "模型文本连接探测的步骤名称" }),
  tools: msg({ message: "工具调用", comment: "大模型工具往返探测的步骤名称" }),
  structured: msg({
    message: "结构化输出",
    comment: "大模型结构化响应探测的步骤名称",
  }),
};

const progressLabels = {
  running: msg({ message: "测试中", comment: "当前模型探测正在运行" }),
  stopping: msg({ message: "正在停止…", comment: "等待当前模型探测停止" }),
  stopped: msg({ message: "已停止", comment: "模型探测已被停止" }),
  failed: msg({ message: "测试未通过", comment: "本轮模型探测有步骤失败" }),
  passed: msg({
    message: "全部通过",
    comment: "本轮模型探测的三个步骤全部通过",
  }),
};

export type ProbeProgress = {
  step: ProbeKind;
  received: readonly ProbeKind[];
  outcome: keyof typeof progressLabels;
};

export function LlmProbeAnnouncement({
  progress,
}: {
  progress: ProbeProgress | null;
}) {
  const { t } = useLingui();
  return (
    <span role="status" className="sr-only">
      {progress &&
        (progress.outcome === "running"
          ? t({
              message: `正在测试${t(stepLabels[progress.step])}`,
              comment: "向读屏宣布当前模型测试步骤，变量为测试类别",
            })
          : t(progressLabels[progress.outcome]))}
    </span>
  );
}

export function LlmModelProbeRow({
  id,
  paramsId,
  connection,
  model,
  contextWindow,
  maxOutputTokens,
  open,
  onOpenChange,
  paramsOpen = false,
  onParamsToggle,
  paramsContent,
  isDefault,
  progress,
  busy,
  editorLocked = false,
  onDefault,
  onRemove,
  onCancel,
  onTest,
}: {
  id: string;
  paramsId?: string;
  connection: LlmConnection;
  model: Pick<LlmModel, "id" | "modelId" | "name">;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  paramsOpen?: boolean;
  onParamsToggle?: () => void;
  paramsContent?: ReactNode;
  isDefault: boolean;
  progress: ProbeProgress | null;
  busy: boolean;
  editorLocked?: boolean;
  onDefault?: () => void;
  onRemove?: () => void;
  onCancel: () => void;
  onTest: () => void;
}) {
  const { t, i18n } = useLingui();
  const running =
    progress?.outcome === "running" || progress?.outcome === "stopping";
  const stopping = progress?.outcome === "stopping";
  const results = connection.probes.filter(
    (probe) => probe.modelId === model.id,
  );
  const stepLabel = progress ? t(stepLabels[progress.step]) : "";
  const stepNumber = progress ? probeKinds.indexOf(progress.step) + 1 : 0;

  const current = results.filter(
    (result) => result.revision === connection.revision,
  );
  const failed =
    progress?.outcome === "failed" ||
    current.some((result) => result.failure && result.failure !== "cancelled");
  const stopped =
    progress?.outcome === "stopped" ||
    current.some((result) => result.failure === "cancelled");
  const needsAttention = t({
    message: "需检查",
    comment: "模型摘要状态，至少一项能力测试失败",
  });
  const summary = (() => {
    if (progress && progress.outcome !== "failed") {
      return t(progressLabels[progress.outcome]);
    }
    if (failed) return needsAttention;
    if (stopped) return t(progressLabels.stopped);
    if (current.length === probeKinds.length) return t(progressLabels.passed);
    if (results.length > current.length) {
      return t({ comment: "配置变化后旧测试失效", message: "已过期" });
    }
    return current.length
      ? t({
          message: "部分已测试",
          comment: "模型只有部分能力已有当前配置的测试结果",
        })
      : t({ comment: "模型能力尚无测试记录", message: "未测试" });
  })();

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <CollapsibleTrigger
          id={id}
          render={<PlainButton type="button" />}
          disabled={busy && !running}
          aria-label={t({
            message: `查看模型 ${model.name}`,
            comment: "打开已保存模型的操作与详情，变量是模型名",
          })}
          className="group/model flex min-w-0 flex-1 basis-52 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          <ChevronDownIcon
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/model:rotate-180"
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <LlmModelLabel model={model} />
              {isDefault ? (
                <Badge variant="secondary">
                  <Trans comment="当前全局默认模型标记">默认</Trans>
                </Badge>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
              <span
                className={
                  failed && !running && !stopped
                    ? "font-medium text-destructive"
                    : current.length === probeKinds.length && !progress
                      ? "font-medium text-foreground/80"
                      : undefined
                }
              >
                {summary}
              </span>
              {contextWindow ? (
                <>
                  <span aria-hidden>·</span>
                  <span>
                    <Trans comment="模型简表中显示已配置上下文容量">
                      上下文 {compactTokens(contextWindow)}
                    </Trans>
                  </span>
                </>
              ) : null}
              {maxOutputTokens ? (
                <>
                  <span aria-hidden>·</span>
                  <span>
                    <Trans comment="用户为模型配置的请求输出限制">
                      输出限制 {compactTokens(maxOutputTokens)}
                    </Trans>
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </CollapsibleTrigger>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {!isDefault && onDefault ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              aria-label={t`将 ${model.name} 设为默认模型`}
              onClick={onDefault}
            >
              <Trans comment="设为全局默认 LLM">设为默认</Trans>
            </Button>
          ) : null}
          <Button
            type="button"
            variant={running ? "secondary" : "outline"}
            size="sm"
            disabled={busy && !running}
            aria-disabled={stopping || undefined}
            aria-label={
              running
                ? stopping
                  ? t(progressLabels.stopping)
                  : t({
                      message: `停止测试 ${model.name}（${stepLabel}）`,
                      comment:
                        "停止模型测试按钮，变量为模型显示名和正在测试的类别",
                    })
                : t`测试模型 ${model.name}`
            }
            onClick={() => {
              if (stopping) return;
              if (running) onCancel();
              else onTest();
            }}
          >
            {running ? (
              <>
                <SquareIcon data-icon="inline-start" aria-hidden />
                {stopping ? (
                  t(progressLabels.stopping)
                ) : (
                  <Trans comment="同一个测试按钮在运行期间展示当前步骤，点击可停止测试">
                    {stepNumber}/3 · {stepLabel} · 停止
                  </Trans>
                )}
              </>
            ) : (
              <Trans comment="对单个模型运行连接、工具与结构化阶梯测试">
                运行测试
              </Trans>
            )}
          </Button>
          {onParamsToggle ? (
            <Button
              id={paramsId}
              type="button"
              variant={paramsOpen ? "secondary" : "ghost"}
              size="sm"
              disabled={editorLocked || busy}
              aria-expanded={paramsOpen}
              aria-label={t({
                message: `模型参数 ${model.name}`,
                comment:
                  "展开或收起当前模型的思考强度与容量参数，变量为模型名称",
              })}
              onClick={onParamsToggle}
            >
              <SlidersHorizontalIcon data-icon="inline-start" aria-hidden />
              <Trans comment="展开单个模型的推理与容量参数">参数</Trans>
            </Button>
          ) : null}
          {onRemove ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-destructive"
              disabled={editorLocked || busy}
              aria-label={t`移除模型 ${model.name}`}
              onClick={onRemove}
            >
              <TrashIcon aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
      {paramsOpen && paramsContent ? (
        <div className="border-t border-border/50 p-3">
          {paramsContent}
        </div>
      ) : null}
      <CollapsibleContent className="border-t border-border/50 bg-muted/20 px-4 py-3">
        {progress && !running ? (
          <p className="pb-2 text-xs font-medium">
            {t(progressLabels[progress.outcome])}
          </p>
        ) : null}
        {results.length || progress ? (
          <ul
            aria-label={t({
              message: "诊断记录",
              comment: "模型分项诊断结果列表名称",
            })}
            className="list-disc divide-y divide-border/70 text-xs marker:text-transparent"
          >
            {probeKinds.map((kind) => {
              const result = results.find((probe) => probe.kind === kind);
              const expired = result && result.revision !== connection.revision;
              const historical =
                result && progress && !progress.received.includes(kind);
              let status: string;
              let tone: StatusTone;
              if (!result) {
                status = t({
                  comment: "模型能力尚无测试记录",
                  message: "未测试",
                });
                tone = "idle";
              } else if (expired) {
                status = t({
                  comment: "配置变化后旧测试失效",
                  message: "已过期",
                });
                tone = "warning";
              } else if (result.failure === "cancelled") {
                status = t(progressLabels.stopped);
                tone = "stopped";
              } else if (result.failure) {
                status = t({ comment: "模型测试未通过", message: "失败" });
                tone = "error";
              } else {
                status = t({ comment: "模型测试通过", message: "通过" });
                tone = "success";
              }
              const currentStep = running && progress.step === kind;
              const statusText = currentStep
                ? t(progressLabels[progress.outcome])
                : progress && !progress.received.includes(kind)
                  ? t({
                      comment: "顺序诊断的本轮测试未执行到此步骤",
                      message: "本次未运行",
                    })
                  : status;
              const statusTone: StatusTone = currentStep
                ? "running"
                : progress && !progress.received.includes(kind)
                  ? "idle"
                  : tone;
              const testedAt =
                result && new Date(Number(result.testedAt) * 1000);
              return (
                <li
                  key={kind}
                  aria-current={currentStep ? "step" : undefined}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
                >
                  <span className="flex-1 font-medium">
                    {t(stepLabels[kind])}
                  </span>
                  <StatusIndicator tone={statusTone}>
                    {statusText}
                  </StatusIndicator>
                  {result && testedAt && !currentStep ? (
                    <span className="basis-full text-muted-foreground">
                      {historical ? (
                        <Trans comment="本轮未执行的步骤仍可查看历史结果，变量为历史状态">
                          历史记录 · {status} ·{" "}
                        </Trans>
                      ) : null}
                      <time dateTime={testedAt.toISOString()}>
                        {testedAt.toLocaleString(i18n.locale)}
                      </time>
                      {result.failure && result.failure !== "cancelled" ? (
                        <> · {i18n._(llmErrors[result.failure])}</>
                      ) : null}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            <Trans>
              尚未运行能力测试，点击右侧「运行测试」可检查连接、工具调用与结构化输出。
            </Trans>
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

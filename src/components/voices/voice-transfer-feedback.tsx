import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import { TaskProgress } from "@/components/task-progress";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/models";
import {
  voiceFailureMessages,
  voiceStatusMessages,
  voiceTaskStageMessages,
} from "@/lib/voice-messages";
import {
  type VoiceError,
  type VoiceImportCounts,
  type VoiceTaskSnapshot,
  voiceImportOutcome,
} from "@/lib/voices";

const transferTitles = {
  Inspect: msg({ comment: "音色包导入前的检查任务", message: "检查音色包" }),
  Import: msg({ comment: "将已选择音色写入音色库的任务", message: "导入音色" }),
  Export: msg({ comment: "将音色打包保存到文件的任务", message: "导出音色包" }),
};

function transferStatus(task: VoiceTaskSnapshot) {
  switch (task.state) {
    case "Running":
      if (task.stage === "Completed") return msg`正在整理处理结果…`;
      return voiceTaskStageMessages[task.stage];
    case "Cancelling":
      return msg`正在取消，请稍候…`;
    case "Failed":
      return msg`处理未完成`;
    case "Cancelled":
      return msg({ comment: "音色传输任务已经停止", message: "已取消" });
    case "Completed":
      if (task.kind === "Import" && voiceImportOutcome(task).unfinished > 0)
        return msg({
          comment: "导入任务已结束，但仍有失败、取消或未执行的音色",
          message: "尚有未完成项",
        });
      if (task.kind !== "Inspect") return msg`处理完成`;
      if (task.preview) return msg`检查完成，等待选择音色`;
      return msg`检查完成`;
  }
}

/** 汇总只列数量不为零的结果：全为零的计数对谁都没有信息量。 */
function ImportSummary({ counts }: { counts: VoiceImportCounts }) {
  const { t } = useLingui();
  const parts: string[] = [];
  if (counts.Imported > 0)
    parts.push(
      t({
        comment: "本次新写入音色库的音色数量",
        message: `新导入 ${counts.Imported}`,
      }),
    );
  if (counts.AlreadyPresent > 0)
    parts.push(
      t({
        comment: "导入时已在音色库中的音色数量",
        message: `已存在 ${counts.AlreadyPresent}`,
      }),
    );
  if (counts.Skipped > 0)
    parts.push(
      t({
        comment: "导入时按选择跳过的音色数量",
        message: `跳过 ${counts.Skipped}`,
      }),
    );
  if (counts.Failed > 0)
    parts.push(
      t({ comment: "导入失败的音色数量", message: `失败 ${counts.Failed}` }),
    );
  if (counts.Cancelled > 0)
    parts.push(
      t({
        comment: "导入中途取消的音色数量",
        message: `取消 ${counts.Cancelled}`,
      }),
    );
  if (counts.NotAttempted > 0)
    parts.push(
      t({
        comment: "因前面的音色失败或取消而没有执行的数目",
        message: `未执行 ${counts.NotAttempted}`,
      }),
    );
  return parts.join(" · ");
}

export function VoiceTransferFailure({
  error,
  filename,
}: {
  error: VoiceError;
  filename?: string;
}) {
  const { t } = useLingui();
  const fileNumber = error.input_index == null ? null : error.input_index + 1;
  return (
    <p role="alert" className="text-sm leading-6 text-destructive">
      {t(voiceFailureMessages[error.code] ?? voiceFailureMessages.Unavailable)}
      {filename ? (
        <span>（{filename}）</span>
      ) : (
        fileNumber !== null && (
          <Trans comment="问题文件在本次选择中的编号，从 1 开始">
            （文件 {fileNumber}）
          </Trans>
        )
      )}
    </p>
  );
}

export function VoiceTransferFeedback({
  task,
  busy = false,
  onCancel,
  onDismiss,
  onPreview,
  onReveal,
  onRetry,
  filenames,
}: {
  task: VoiceTaskSnapshot;
  busy?: boolean;
  onCancel?: () => void;
  onDismiss?: () => void;
  onPreview?: () => void;
  onReveal?: () => void;
  onRetry?: () => void;
  filenames?: string[];
}) {
  const { t } = useLingui();
  const running = task.state === "Running";
  const active = running || task.state === "Cancelling";
  const outcome = voiceImportOutcome(task);
  // 全部成功时逐项列表与汇总、行内安装状态完全重复，只在有未完成项时提供。
  const showItems =
    task.items.length > 0 && (task.kind !== "Import" || outcome.unfinished > 0);
  const failure = task.error ?? task.items.find((item) => item.error)?.error;
  const measured = running && task.stage !== "Completed";
  const processed =
    task.bytes != null && Number.isFinite(task.bytes) && task.bytes > 0
      ? formatBytes(task.bytes)
      : null;
  return (
    <section className="flex min-w-0 flex-col gap-3 border-y py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{t(transferTitles[task.kind])}</h3>
        {!measured && (
          <p role="status" className="text-sm text-muted-foreground">
            {t(transferStatus(task))}
          </p>
        )}
      </div>
      {measured && (
        <TaskProgress
          unit="items"
          label={t(transferStatus(task))}
          current={task.completed}
          total={task.total}
          detail={processed ? t`已处理 ${processed}` : null}
        />
      )}
      {failure && (
        <VoiceTransferFailure
          error={failure}
          filename={
            failure.input_index == null
              ? undefined
              : filenames?.[failure.input_index]
          }
        />
      )}
      {!failure && task.state === "Failed" && (
        <p role="alert" className="text-sm text-destructive">
          <Trans>操作未完成，请检查文件和存储权限后重新操作。</Trans>
        </p>
      )}
      {task.kind === "Import" && !active && task.items.length > 0 && (
        <p role="status" className="text-sm leading-6">
          <ImportSummary counts={outcome.counts} />
        </p>
      )}
      {task.kind === "Export" &&
        task.filename &&
        task.state === "Completed" && (
          <p className="text-sm wrap-break-word">
            <Trans comment="音色包已实际发布到用户选择的保存位置">
              已保存：{task.filename}
            </Trans>
          </p>
        )}
      {task.kind === "Import" &&
        (task.state === "Failed" || task.state === "Cancelled") && (
          <p className="text-sm text-muted-foreground">
            <Trans>
              已导入的音色会保留。重新检查原音色包后，可跳过已存在的音色。
            </Trans>
          </p>
        )}
      {task.kind === "Export" &&
        !onRetry &&
        (task.state === "Failed" || task.state === "Cancelled") && (
          <p className="text-sm text-muted-foreground">
            <Trans>请在我的音色中重新选择音色与保存位置，再次导出。</Trans>
          </p>
        )}
      <div className="flex flex-wrap gap-2">
        {active ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || task.state === "Cancelling" || !onCancel}
            onClick={onCancel}
          >
            <Trans comment="请求停止音色后台任务">取消任务</Trans>
          </Button>
        ) : (
          <>
            {task.preview && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !onPreview}
                onClick={onPreview}
              >
                <Trans comment="打开已检查音色包的选择列表">查看导入预览</Trans>
              </Button>
            )}
            {task.kind === "Export" &&
              task.state === "Completed" &&
              onReveal && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onReveal}
                >
                  <Trans>在文件夹中显示</Trans>
                </Button>
              )}
            {(task.state === "Failed" || task.state === "Cancelled") &&
              (task.kind === "Export" ? (
                onRetry ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={onRetry}
                  >
                    <Trans>重试导出</Trans>
                  </Button>
                ) : (
                  <Link
                    to="/voices"
                    search={{ library: "library" }}
                    className={buttonVariants({
                      size: "sm",
                      variant: "outline",
                    })}
                  >
                    <Trans comment="重新选择要导出的音色">前往音色库</Trans>
                  </Link>
                )
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !onPreview}
                  onClick={onPreview}
                >
                  <Trans comment="重新打开音色导入对话框，需选择并检查文件">
                    重新选择音色包
                  </Trans>
                </Button>
              ))}
            {/* 放在操作行里保持内容宽度：直接落在纵向分节上会被拉伸成整宽。 */}
            {showItems && (
              <AuxiliaryDialog
                title={
                  <Trans comment="展开逐项导入结果">查看每个音色的结果</Trans>
                }
              >
                <ul className="mt-2 max-h-48 divide-y overflow-y-auto">
                  {task.items.map((item) => (
                    <li key={item.entry} className="space-y-1 py-2">
                      <p className="wrap-break-word">
                        {item.name} · {t(voiceStatusMessages[item.status])}
                      </p>
                      {item.files?.length > 0 && (
                        <p className="text-xs wrap-break-word text-muted-foreground">
                          <Trans>来源文件：{item.files.join("、")}</Trans>
                        </p>
                      )}
                      {item.error && (
                        <VoiceTransferFailure error={item.error} />
                      )}
                    </li>
                  ))}
                </ul>
              </AuxiliaryDialog>
            )}
            {onDismiss && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={onDismiss}
              >
                <Trans comment="关闭音色任务结果，不删除已导入资产">
                  关闭结果
                </Trans>
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

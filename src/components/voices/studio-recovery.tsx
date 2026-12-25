import { Trans, useLingui } from "@lingui/react/macro";
import { RecoveryBanner } from "@/components/recovery-banner";
import { Button } from "@/components/ui/button";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import {
  canAbandonStudioOperation,
  canRetryStudioOperation,
} from "@/lib/studio-operations";

export function StudioRecovery() {
  const operations = useStudioOperations();
  const { t } = useLingui();
  return Array.from(operations.entries.values())
    .filter(
      (operation) =>
        operation.recovering && operation.request.kind !== "audition",
    )
    .map((operation) => {
      if (operation.request.kind === "audition") return null;
      const target =
        operation.request.kind === "design"
          ? operation.request.name
          : operation.request.engine;
      const showRetry = canRetryStudioOperation(operation);
      const showAbandon = canAbandonStudioOperation(operation);
      return (
        <RecoveryBanner
          key={operation.identity}
          title={
            operation.request.kind === "design" ? (
              <Trans>音色设计：{target}</Trans>
            ) : (
              <Trans>准备设计引擎：{target}</Trans>
            )
          }
          description={
            operation.busy ? (
              <Trans>正在确认任务…</Trans>
            ) : operation.startError === "retired" ? (
              <Trans>原任务已移除，不会重复创建；可重新读取后停止恢复。</Trans>
            ) : operation.startError === "limit" ? (
              <Trans>
                本次会话的任务身份数量已达上限；请停止恢复并重启应用后再创建任务。
              </Trans>
            ) : operation.missing ? (
              <Trans>任务已创建，但当前列表中找不到；它可能已被移除。</Trans>
            ) : operation.phase === "read" ? (
              <Trans>任务已创建，读取状态失败。</Trans>
            ) : (
              <Trans>
                请求尚未确认；重试会沿用原请求，停止恢复不会撤销可能已开始的任务。
              </Trans>
            )
          }
          error={
            operation.abandonFailed ? (
              <Trans>重新读取失败，原请求仍保留。</Trans>
            ) : undefined
          }
          actions={
            showRetry || showAbandon ? (
              <>
                {showRetry && (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={
                      operation.phase === "read"
                        ? t`重新读取「${target}」任务`
                        : t`重试「${target}」的原请求`
                    }
                    onClick={() => void operations.resume(operation.identity)}
                  >
                    {operation.phase === "read" ? (
                      <Trans>重试读取</Trans>
                    ) : (
                      <Trans>重试原请求</Trans>
                    )}
                  </Button>
                )}
                {showAbandon && (
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={t`读取后停止恢复「${target}」`}
                    onClick={() => void operations.abandon(operation.identity)}
                  >
                    <Trans>读取后停止恢复</Trans>
                  </Button>
                )}
              </>
            ) : undefined
          }
        />
      );
    });
}

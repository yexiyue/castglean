import { Trans, useLingui } from "@lingui/react/macro";
import { RecoveryBanner } from "@/components/recovery-banner";
import { Button } from "@/components/ui/button";
import { useStudioOperations } from "@/hooks/use-studio-operations";

export function ReferenceRecovery() {
  const operations = useStudioOperations();
  const { t } = useLingui();
  const op = operations.reference;
  if (!op?.recovering) return null;
  return (
    <RecoveryBanner
      title={<Trans>参考录音：{op.name}</Trans>}
      description={
        op.busy ? (
          <Trans>正在确认参考录音…</Trans>
        ) : op.missing ? (
          <Trans>候选已创建，但当前列表中找不到；它可能已被移除。</Trans>
        ) : op.phase === "read" ? (
          <Trans>候选已创建，读取列表失败。</Trans>
        ) : (
          <Trans>
            创建结果尚未确认；重试保留原请求，停止恢复前请检查候选列表。
          </Trans>
        )
      }
      error={
        !op.busy && op.failed && op.phase === "create" ? (
          <Trans>
            原请求可能因录音无效或已释放而失败；重试不会重复创建同一候选。读取后停止恢复，可重新提交。
          </Trans>
        ) : undefined
      }
      actions={
        !op.busy ? (
          <>
            <Button
              size="xs"
              variant="outline"
              aria-label={
                op.phase === "read"
                  ? t`重新读取「${op.name}」的录音候选`
                  : t`重试「${op.name}」的录音候选创建`
              }
              onClick={() => void operations.resumeReference()}
            >
              {op.phase === "read" ? (
                <Trans>重试读取</Trans>
              ) : (
                <Trans>重试原请求</Trans>
              )}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              aria-label={t`读取后停止恢复「${op.name}」的录音候选创建`}
              onClick={() => void operations.abandonReference()}
            >
              <Trans>读取后停止恢复</Trans>
            </Button>
          </>
        ) : undefined
      }
    />
  );
}

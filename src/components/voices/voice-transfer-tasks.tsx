import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { toast } from "@/components/ui/toast";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import { commands } from "@/lib/bindings";
import { voiceImportSettled } from "@/lib/voices";
import {
  VoiceTransferFailure,
  VoiceTransferFeedback,
} from "./voice-transfer-feedback";

export function VoiceTransferTasks({
  transfers,
  onPreview,
  nonExportOnly = false,
  exportOnly = false,
  excludeId,
}: {
  transfers: VoiceTransfers;
  onPreview?: () => void;
  nonExportOnly?: boolean;
  exportOnly?: boolean;
  excludeId?: number | null;
}) {
  const { t } = useLingui();
  const [revealFailedId, setRevealFailedId] = useState<number | null>(null);
  // 全部成功的导入不留在页面上，由这里补一条顶部提示。回执在 hook 里排队，
  // takeReceipts 取走即清空：同页多个实例和开发模式的重放都不会重复提示。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 版本号只用来触发领取，不参与计算
  useEffect(() => {
    for (const { imported, present } of transfers.takeReceipts()) {
      let title: string;
      if (imported > 0 && present > 0)
        title = t`已导入 ${imported} 个音色，${present} 个已在音色库中`;
      else if (imported > 0) title = t`已导入 ${imported} 个音色`;
      else title = t`${present} 个音色已在音色库中，没有重复导入`;
      toast.add({ type: "success", title });
    }
  }, [t, transfers.receiptVersion, transfers.takeReceipts]);
  const tasks = transfers.tasks.filter(
    (task) =>
      task.id !== excludeId &&
      !voiceImportSettled(task) &&
      (!nonExportOnly || task.kind !== "Export") &&
      (!exportOnly || task.kind === "Export"),
  );
  if ((exportOnly || !transfers.error) && tasks.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {!exportOnly && transfers.error && (
        <VoiceTransferFailure error={transfers.error} />
      )}
      {tasks.map((task) => {
        const selection = transfers.exportSelections[task.id];
        return (
          <div key={task.id}>
            <VoiceTransferFeedback
              task={task}
              busy={transfers.pending}
              onPreview={onPreview}
              onReveal={() => {
                setRevealFailedId(null);
                void transfers.run(async () => {
                  try {
                    await commands.revealVoiceExport(task.id);
                  } catch {
                    setRevealFailedId(task.id);
                  }
                });
              }}
              onRetry={
                selection && !transfers.busy
                  ? () =>
                      void transfers.startExport(selection.scope, selection.ids)
                  : undefined
              }
              onCancel={() => void transfers.cancel(task.id)}
              onDismiss={() =>
                void transfers.run(() => transfers.dismiss(task.id))
              }
            />
            {revealFailedId === task.id && (
              <p role="alert" className="mt-1 text-xs text-destructive">
                <Trans>无法定位已保存的音色包</Trans>
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

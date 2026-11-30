import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import { commands } from "@/lib/bindings";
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
  const [revealFailedId, setRevealFailedId] = useState<number | null>(null);
  const tasks = transfers.tasks.filter(
    (task) =>
      task.id !== excludeId &&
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

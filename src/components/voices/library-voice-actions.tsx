import { Trans } from "@lingui/react/macro";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import { commands, type LibraryVoice } from "@/lib/bindings";
import { auditionIdentity } from "@/lib/studio-operations";
import type { VoiceEditOperations } from "@/lib/voice-edit-operations";
import type { VoiceInventory } from "@/lib/voices";
import { AuditionPanel } from "./audition-panel";
import { LibraryVoiceDescriptionEditor } from "./library-voice-editor";
import { VoiceBindingUsage } from "./voice-binding-usage";
import {
  LibraryVoiceProperties,
  VoiceDetailContent,
  VoiceReference,
} from "./voice-detail-content";

export function LibraryVoiceActions({
  voice,
  onChanged,
  draft,
  onDraftChange,
  operations,
  onReconciled,
  exportFeedback,
  referenced = [],
  deleteFeedback = null,
}: {
  voice: LibraryVoice;
  onChanged: () => Promise<void>;
  draft?: { name?: string; description?: string };
  onDraftChange: (
    field: "name" | "description",
    value: string | null,
    expected?: string,
  ) => void;
  operations: VoiceEditOperations;
  onReconciled: (inventory: VoiceInventory) => void;
  exportFeedback?: ReactNode;
  referenced?: { projectId: string; projectTitle: string }[];
  deleteFeedback?: "deleting" | "cancelled" | "delete-error" | null;
}) {
  const studio = useVoiceStudio();
  const auditions = useStudioOperations();
  const auditionKey = auditionIdentity({ kind: "library", id: voice.id });
  const auditionPending = auditions.entries.has(auditionKey);
  useSyncExternalStore(
    operations.subscribe,
    operations.snapshot,
    operations.snapshot,
  );
  const editing = operations.isPending(voice.id);
  const unknown = operations.unknownEdit(voice.id);
  const [recovery, setRecovery] = useState<VoiceInventory | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [replayFailed, setReplayFailed] = useState(false);
  const [recoveryChanged, setRecoveryChanged] = useState(false);
  const [playError, setPlayError] = useState(false);

  const banner =
    exportFeedback || unknown || referenced.length > 0 || deleteFeedback ? (
      <div className="flex flex-col gap-3">
        {exportFeedback}
        {referenced.length > 0 && (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-destructive/25 p-3"
          >
            <p className="text-sm font-medium">
              <Trans comment="删除被工程绑定引用阻止">
                此音色正被工程使用，先解绑再删除。
              </Trans>
            </p>
            <ul className="list-inside list-disc text-xs text-muted-foreground">
              {referenced.map((reference) => (
                <li key={reference.projectId}>
                  {reference.projectTitle || reference.projectId}
                </li>
              ))}
            </ul>
          </div>
        )}
        {deleteFeedback === "deleting" && (
          <p role="status" className="text-xs text-muted-foreground">
            <Trans>等待系统确认或删除完成…</Trans>
          </p>
        )}
        {deleteFeedback === "delete-error" && (
          <p role="alert" className="text-xs text-destructive">
            <Trans>
              删除未完成。请等待试听、生成或导入导出任务结束后重试，并检查存储权限。
            </Trans>
          </p>
        )}
        {unknown && (
          <div
            role="alert"
            className="flex flex-col items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm"
          >
            <p>
              {unknown.phase === "read" ? (
                <Trans>音色修改已确认，待读取当前音色。</Trans>
              ) : (
                <Trans>
                  上次音色修改的结果尚未确认。重试会使用原操作身份。
                </Trans>
              )}
            </p>
            {unknown.phase === "write" && (
              <p className="text-xs text-muted-foreground">
                <Trans>原操作可能仍在完成，当前值之后仍可能变化。</Trans>
              </p>
            )}
            {replayFailed && (
              <p className="text-xs text-destructive">
                <Trans>
                  原操作仍未确认，请重试或读取当前值后决定如何处理。
                </Trans>
              </p>
            )}
            {recoveryFailed && (
              <p className="text-xs text-destructive">
                <Trans>无法读取当前音色，请重试。</Trans>
              </p>
            )}
            {recovery && (
              <>
                {unknown.phase === "write" ? (
                  <p className="text-xs text-muted-foreground">
                    {(unknown.field === "name"
                      ? recovery.voices.find((item) => item.id === voice.id)
                          ?.name
                      : recovery.voices.find((item) => item.id === voice.id)
                          ?.description) === unknown.value ? (
                      <Trans>
                        当前值与提交内容一致，但没有收到原操作的确认。
                      </Trans>
                    ) : (
                      <Trans>当前值与提交内容不同，原操作仍未确认。</Trans>
                    )}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <Trans>
                      修改已经保存，采用当前值不会撤销已保存的修改。
                    </Trans>
                  </p>
                )}
                <p className="text-xs wrap-anywhere whitespace-pre-wrap">
                  <Trans>当前值：</Trans>{" "}
                  {(unknown.field === "name"
                    ? recovery.voices.find((item) => item.id === voice.id)?.name
                    : recovery.voices.find((item) => item.id === voice.id)
                        ?.description) || "—"}
                </p>
                {recoveryChanged && (
                  <p className="text-xs text-muted-foreground">
                    <Trans>音色内容已变化，请再次确认当前值。</Trans>
                  </p>
                )}
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={recovering || editing}
                onClick={() => {
                  setRecovering(true);
                  setReplayFailed(false);
                  setRecoveryFailed(false);
                  void operations
                    .resume(voice.id, async (edit) => {
                      if (edit.phase === "write") {
                        try {
                          if (edit.field === "name")
                            await commands.renameLibraryVoice(
                              voice.id,
                              edit.value ?? "",
                              edit.operationId,
                            );
                          else
                            await commands.describeLibraryVoice(
                              voice.id,
                              edit.value,
                              edit.operationId,
                            );
                        } catch {
                          setReplayFailed(true);
                          return;
                        }
                        operations.confirmUnknown(voice.id, edit.operationId);
                      }
                      const inventory = await commands.listLibraryVoices();
                      const current = inventory.voices.find(
                        (item) => item.id === voice.id,
                      );
                      if (!current) throw new Error("voice_unavailable");
                      onReconciled(inventory);
                      operations.resolveUnknown(voice.id, edit.operationId);
                    })
                    .catch(() => setRecoveryFailed(true))
                    .finally(() => setRecovering(false));
                }}
              >
                {unknown.phase === "read" ? (
                  <Trans>重新读取已保存音色</Trans>
                ) : (
                  <Trans>重试原音色修改</Trans>
                )}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={recovering}
                onClick={() => {
                  setRecovering(true);
                  setRecoveryFailed(false);
                  setRecoveryChanged(false);
                  void commands
                    .listLibraryVoices()
                    .then((inventory) => {
                      if (
                        !inventory.voices.some((item) => item.id === voice.id)
                      )
                        throw new Error("voice_unavailable");
                      setRecovery(inventory);
                    })
                    .catch(() => {
                      setRecovery(null);
                      setRecoveryFailed(true);
                    })
                    .finally(() => setRecovering(false));
                }}
              >
                <Trans>读取当前音色</Trans>
              </Button>
              {recovery && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={recovering}
                  onClick={() => {
                    setRecovering(true);
                    setRecoveryFailed(false);
                    void commands
                      .listLibraryVoices()
                      .then((latest) => {
                        const previous = recovery.voices.find(
                          (item) => item.id === voice.id,
                        );
                        const current = latest.voices.find(
                          (item) => item.id === voice.id,
                        );
                        if (!current) throw new Error("voice_unavailable");
                        if (
                          current.name !== previous?.name ||
                          current.description !== previous.description
                        ) {
                          setRecovery(latest);
                          setRecoveryChanged(true);
                          return;
                        }
                        operations.abandonUnknown(voice.id);
                        onReconciled(latest);
                      })
                      .catch(() => setRecoveryFailed(true))
                      .finally(() => setRecovering(false));
                  }}
                >
                  {unknown.phase === "read" ? (
                    <Trans>采用当前值并结束核对</Trans>
                  ) : (
                    <Trans>采用当前值并放弃本次修改</Trans>
                  )}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    ) : null;

  return (
    <VoiceDetailContent
      banner={banner}
      properties={
        <LibraryVoiceProperties
          voice={voice}
          descriptionEditor={
            <LibraryVoiceDescriptionEditor
              key={`${voice.id}:${unknown ? "recovering" : "editing"}`}
              voiceId={voice.id}
              saved={voice.description ?? null}
              draft={draft?.description}
              onSaved={onChanged}
              onDraftChange={(value, expected) =>
                onDraftChange("description", value, expected)
              }
              busy={
                studio.pending ||
                editing ||
                !!unknown ||
                auditionPending ||
                !studio.desktop
              }
              perform={(action) => operations.run(voice.id, action)}
              onUnknown={(nextDraft, value, operationId, phase) =>
                operations.markUnknown(voice.id, {
                  field: "description",
                  draft: nextDraft,
                  value,
                  operationId,
                  phase,
                })
              }
            />
          }
        />
      }
      references={<VoiceBindingUsage voiceId={voice.id} />}
      reference={
        <VoiceReference
          voice={voice}
          busy={studio.pending || !studio.desktop}
          failed={playError}
          onLoadAudio={async () => {
            setPlayError(false);
            try {
              return await commands.voiceReferenceAudio(voice.id);
            } catch (cause) {
              setPlayError(true);
              throw cause;
            }
          }}
        />
      }
      audition={
        <AuditionPanel
          layout="section"
          studio={studio}
          duration={voice.duration}
          voice={{ kind: "library", id: voice.id }}
        />
      }
    />
  );
}

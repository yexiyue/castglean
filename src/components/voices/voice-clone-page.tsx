import { Trans } from "@lingui/react/macro";
import { Link, useBlocker, useSearch } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";
import { FileAudioIcon, MonitorIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useDragImport } from "@/hooks/use-drag-import";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type { CloneEntry } from "@/lib/bindings";
import type { CloneOrigin } from "@/lib/clone-application";
import { useWorkspaceState } from "@/lib/desktop-session";
import { MAX_TAKES } from "./listen-batch";
import { ListenSave } from "./listen-save";
import { ListenEditor, ListenNotice } from "./listen-studio";
import { useListenHandoff } from "./use-listen-handoff";
import { VoiceCandidate } from "./voice-candidate";
import { VoiceCreationColumns, VoiceCreationPage } from "./voice-creation-page";

export function VoiceClonePage() {
  const { entry, model, library } = useSearch({ from: "/voices/clone" });
  const [origin] = useWorkspaceState<CloneOrigin | null>(
    "voices",
    "clone-origin",
    null,
  );
  const source = entry ?? (model ? "model_center" : "other");
  const project = source === "project" ? origin : null;
  return (
    <VoiceCreationPage
      method="clone"
      entry={source}
      library={library}
      actions={
        project && (
          <Link
            className="text-sm underline underline-offset-4"
            to="/project/$id"
            params={{ id: project.projectId }}
            search={{ section: "characters" }}
          >
            <Trans>返回「{project.label}」，不更改声音</Trans>
          </Link>
        )
      }
    >
      <CloneWorkspace entry={source} origin={project} model={model} />
    </VoiceCreationPage>
  );
}

function CloneWorkspace({
  entry,
  origin,
  model,
}: {
  entry: CloneEntry;
  origin: CloneOrigin | null;
  model?: string;
}) {
  const studio = useVoiceStudio();
  const handoff = useListenHandoff(entry, origin);
  const { session } = handoff;
  const { batch, picker, opening, remote, failed, importError } = session;
  const [editing, setEditing] = useState(false);
  const [audition, setAudition] = useState(false);
  const [isolating, setIsolating] = useState(false);
  const locked =
    !!picker || opening || !!remote || session.closing || audition || isolating;
  const pending = locked || editing;
  useBlocker({
    enableBeforeUnload: false,
    shouldBlockFn: ({ current, next }) =>
      current.pathname !== next.pathname && (pending || !!batch?.plan?.busy),
  });
  const full = batch?.rows.length === MAX_TAKES;
  const disabled = pending || full || !!batch?.plan;
  const dragging = useDragImport(() => {
    if (!disabled) void handoff.pick(true);
  }, "clone_error");
  const audioActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size={batch ? "sm" : "default"}
        variant={batch ? "outline" : "default"}
        disabled={disabled}
        onClick={() => void handoff.pick()}
      >
        <FileAudioIcon aria-hidden="true" />
        <Trans>导入音频</Trans>
      </Button>
      <Button
        type="button"
        size={batch ? "sm" : "default"}
        variant="outline"
        disabled={disabled || session.source !== "ready"}
        onClick={() => void handoff.sync("open")}
      >
        <MonitorIcon aria-hidden="true" />
        <Trans>听声克隆</Trans>
      </Button>
    </div>
  );
  const notice = (
    <>
      <ListenNotice handoff={handoff} />
      {picker && (
        <div role="status" className="flex items-center gap-2">
          <Trans>正在导入音频…</Trans>
          <Button variant="outline" size="xs" onClick={handoff.cancelImport}>
            <Trans>取消导入</Trans>
          </Button>
        </div>
      )}
      {importError && (
        <p role="alert" className="text-destructive">
          {importError}
        </p>
      )}
      {failed.length > 0 && (
        <p role="alert" className="wrap-anywhere text-destructive">
          <Trans>
            未能导入以下文件，请检查格式、时长和剩余名额后重新导入。
          </Trans>{" "}
          {failed.join("、")}
        </p>
      )}
      {dragging && !disabled && (
        <p role="status">
          <Trans>松开以导入音频</Trans>
        </p>
      )}
    </>
  );
  const showDraft = batch && !remote && !opening;
  return (
    <div
      className={cn(
        "size-full text-sm",
        dragging && !disabled && "bg-accent/50",
      )}
    >
      {!showDraft ? (
        <section className="mx-auto flex min-h-full w-full max-w-xl flex-col items-center justify-center gap-4 px-5 py-12 text-center lg:pb-[12vh]">
          {!remote && !opening && (
            <>
              <h2 className="text-lg font-semibold">
                <Trans>添加参考音频</Trans>
              </h2>
              <p className="max-w-sm text-sm text-muted-foreground">
                <Trans>
                  把音频文件拖到这里，或打开小窗录制电脑声音、手机外放或自己的声音。
                </Trans>
              </p>
              {audioActions}
              <p className="text-xs text-muted-foreground">
                <Trans>选择同一人清晰说话的片段，最多 8 段。</Trans>
              </p>
            </>
          )}
          {notice}
          {!session.occupied &&
            studio.creationCandidates("imported").map((candidate) => (
              <div key={candidate.id} className="w-full min-w-0 text-left">
                <VoiceCandidate
                  candidate={candidate}
                  studio={studio}
                  entry={entry}
                />
              </div>
            ))}
        </section>
      ) : (
        <VoiceCreationColumns
          editor={
            <>
              {!batch.plan && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">
                    <Trans>参考音频</Trans>{" "}
                    <span className="font-normal text-muted-foreground tabular-nums">
                      {batch.rows.length} / {MAX_TAKES}
                    </span>
                  </h2>
                  {full ? (
                    <span className="text-xs text-muted-foreground">
                      <Trans>移除一段后可继续添加</Trans>
                    </span>
                  ) : (
                    audioActions
                  )}
                </div>
              )}
              {notice}
              <ListenEditor
                handoff={handoff}
                pending={pending}
                locked={locked}
                setPending={setEditing}
                isolating={isolating}
                setIsolating={setIsolating}
              />
            </>
          }
        >
          <ListenSave
            initialModel={model}
            handoff={handoff}
            studio={studio}
            pending={pending}
            onBusy={setAudition}
          />
        </VoiceCreationColumns>
      )}
    </div>
  );
}

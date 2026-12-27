import { Trans } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  flushForUpdate,
  playingForUpdate,
} from "@/hooks/use-listening-bookmark";
import { commands, events } from "@/lib/bindings";
import { pauseChapterPlayback } from "@/lib/chapter-playback";
import { useDesktopSession } from "@/lib/desktop-session";
import { updateIssue } from "@/lib/desktop-updates";
import { useLocalProjects } from "@/lib/local-projects";

/** All native close/quit requests reach the host boundary, including the traffic lights. */
export function WindowCloseGuard() {
  const { draft, pendingSources } = useLocalProjects();
  const {
    canCloseAll,
    hasPendingCandidateOperations,
    hasPendingBindingOperations,
    hasPendingSegmentEdits,
    hasUnsavedVoiceEdits,
    hasPendingStudioOperations,
    hasPendingAiStarts,
    hasUnsavedConnectionSettings,
    hasUnsavedStructure,
  } = useDesktopSession();
  const unsaved = !!(
    draft.title.trim() ||
    draft.description.trim() ||
    pendingSources
  );
  const latestUnsaved = useRef(unsaved);
  useEffect(() => {
    latestUnsaved.current = unsaved;
  }, [unsaved]);
  const pending = useRef(false);
  const readEdits = useCallback(
    () => ({
      unsaved: latestUnsaved.current,
      pendingCandidate: hasPendingCandidateOperations(),
      pendingBinding: hasPendingBindingOperations(),
      pendingSegment: hasPendingSegmentEdits(),
      unsavedVoice: hasUnsavedVoiceEdits(),
      pendingStudio: hasPendingStudioOperations(),
      pendingAi: hasPendingAiStarts(),
      unsavedConnection: hasUnsavedConnectionSettings(),
      unsavedStructure: hasUnsavedStructure(),
    }),
    [
      hasPendingCandidateOperations,
      hasPendingBindingOperations,
      hasPendingSegmentEdits,
      hasUnsavedVoiceEdits,
      hasPendingStudioOperations,
      hasPendingAiStarts,
      hasUnsavedConnectionSettings,
      hasUnsavedStructure,
    ],
  );
  type Request = ReturnType<typeof readEdits> & {
    updating: boolean;
    tasks: number;
    revision?: number;
    playing: boolean;
  };
  const [context, setContext] = useState<Request | null>(null);
  const [failed, setFailed] = useState(false);
  const [closing, setClosing] = useState(false);
  const install = useCallback(
    async (request: Request) => {
      const shell = document.getElementById("root");
      const wasInert = shell?.inert;
      if (shell) shell.inert = true;
      try {
        const saved = flushForUpdate();
        if (request.playing) pauseChapterPlayback();
        try {
          await saved;
        } catch {
          updateIssue("bookmark");
          return;
        }
        const edits = readEdits();
        if (
          Object.entries(edits).some(
            ([key, value]) => value && !request[key as keyof typeof edits],
          ) ||
          (!request.playing && playingForUpdate())
        ) {
          updateIssue("action");
          return;
        }
        if (request.revision === undefined) throw new Error();
        await commands.desktopUpdateInstall(request.revision);
      } catch {
        updateIssue("action");
      } finally {
        if (shell) shell.inert = !!wasInert;
        pending.current = false;
        setClosing(false);
        setContext(null);
      }
    },
    [readEdits],
  );
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const stops: (() => void)[] = [];
    async function handleRequest(updating: boolean, revision?: number) {
      if (disposed || pending.current) return;
      pending.current = true;
      setFailed(false);
      try {
        if (!(await canCloseAll())) {
          pending.current = false;
          if (updating) updateIssue("action");
          return;
        }
        const snapshot = await commands.windowCloseContext();
        if (disposed) return;
        if (updating && snapshot.active_tasks) {
          pending.current = false;
          updateIssue("tasks");
          return;
        }
        const edits = readEdits();
        const next = {
          ...edits,
          updating,
          tasks: snapshot.active_tasks,
          revision,
          playing: updating && playingForUpdate(),
        };
        if (Object.values(edits).some(Boolean) || next.tasks || next.playing)
          setContext(next);
        else if (updating) await install(next);
        else {
          await commands.confirmWindowClose();
          pending.current = false;
        }
      } catch {
        if (disposed) return;
        if (updating) {
          pending.current = false;
          updateIssue("tasks");
          return;
        }
        setFailed(true);
        setContext({
          ...readEdits(),
          updating: false,
          tasks: 0,
          playing: false,
        });
      }
    }
    function retain(unlisten: () => void) {
      if (disposed) unlisten();
      else stops.push(unlisten);
    }
    void events.windowCloseRequested
      .listen(() => handleRequest(false))
      .then(retain)
      .catch(() => {
        if (!disposed) {
          setFailed(true);
          setContext({
            ...readEdits(),
            updating: false,
            playing: false,
            tasks: 0,
          });
        }
      });
    void events.desktopUpdateInstallRequested
      .listen(({ payload }) => handleRequest(true, payload))
      .then(retain)
      .catch(() => {
        if (!disposed) updateIssue("action");
      });
    return () => {
      disposed = true;
      for (const stop of stops) stop();
    };
  }, [canCloseAll, install, readEdits]);
  async function confirm() {
    setClosing(true);
    if (context?.updating) return install(context);
    try {
      await commands.confirmWindowClose();
    } catch {
      setFailed(true);
      setClosing(false);
    }
  }
  const unresolved =
    context?.updating &&
    (context.pendingAi ||
      context.pendingCandidate ||
      context.pendingSegment ||
      context.pendingStudio ||
      context.pendingBinding ||
      context.unsavedConnection ||
      context.unsavedStructure ||
      context.unsavedVoice);
  return (
    <AlertDialog
      open={context !== null}
      onOpenChange={(open) => {
        if (!open && !closing) {
          pending.current = false;
          setContext(null);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {unresolved ? (
              <Trans>请先处理未完成的操作</Trans>
            ) : context?.updating ? (
              <Trans>安装更新并重新启动 CastGlean？</Trans>
            ) : (
              <Trans comment="确认关闭整个应用窗口的对话框标题">
                关闭 CastGlean？
              </Trans>
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {context?.playing && (
              <span className="block">
                <Trans>重启将暂停播放，并保存当前收听位置。</Trans>
              </span>
            )}
            {context?.unsaved && (
              <span className="block">
                <Trans>
                  尚有未提交的新建信息，关闭后这些信息可能丢失。已提交的本地工程会保留。
                </Trans>
              </span>
            )}
            {!!context?.tasks && (
              <span className="block">
                <Trans>
                  后台任务尚未结束，关闭后任务将停止；已保存的音色和文件会保留。
                </Trans>
              </span>
            )}
            {context?.pendingCandidate && (
              <span className="block">
                <Trans>
                  候选操作尚未完成恢复；关闭后将无法按原操作身份继续核对。
                </Trans>
              </span>
            )}
            {context?.pendingBinding && (
              <span className="block">
                <Trans>
                  角色资料有未保存草稿或待核对操作；关闭后草稿及原操作身份可能丢失。
                </Trans>
              </span>
            )}
            {context?.pendingSegment && (
              <span className="block">
                <Trans>
                  片段修改尚未完成核对；关闭后将无法按原操作身份继续恢复。
                </Trans>
              </span>
            )}
            {context?.unsavedVoice && (
              <span className="block">
                <Trans>
                  音色修改尚未保存或确认。关闭后草稿和本次会话的恢复凭据会丢失，无法安全重试原操作。
                </Trans>
              </span>
            )}
            {context?.pendingStudio && (
              <span className="block">
                <Trans>
                  声音配置草稿或任务请求尚未完成，关闭后草稿及原请求身份可能丢失。
                </Trans>
              </span>
            )}
            {context?.pendingAi && (
              <span className="block">
                <Trans>
                  助手请求尚未核对；关闭后本次请求身份会丢失，无法继续按原身份恢复。
                </Trans>
              </span>
            )}
            {context?.unsavedConnection && (
              <span className="block">
                <Trans>
                  设置草稿或保存结果尚未确认；关闭后草稿、密钥输入及原请求身份会丢失。
                </Trans>
              </span>
            )}
            {context?.unsavedStructure && (
              <span className="block">
                <Trans>
                  章节结构草稿或修改结果尚未确认；关闭后草稿和本次恢复身份会丢失。
                </Trans>
              </span>
            )}
            {failed && (
              <span role="alert" className="block text-destructive">
                <Trans>无法完成窗口操作。请取消后重试。</Trans>
              </span>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={closing}>
            {unresolved || (context?.updating && context.unsaved) ? (
              <Trans>返回处理</Trans>
            ) : (
              <Trans comment="取消关闭应用，返回工作台">继续使用</Trans>
            )}
          </AlertDialogCancel>
          {!unresolved && (
            <Button
              variant={
                context?.updating && !context.unsaved
                  ? "default"
                  : "destructive"
              }
              disabled={closing || failed}
              onClick={() => void confirm()}
            >
              {context?.updating ? (
                context.unsaved ? (
                  <Trans>放弃未提交的导入并安装</Trans>
                ) : (
                  <Trans>暂停并重启</Trans>
                )
              ) : (
                <Trans comment="确认丢弃未保存会话并停止任务，关闭整个应用窗口">
                  仍然关闭
                </Trans>
              )}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

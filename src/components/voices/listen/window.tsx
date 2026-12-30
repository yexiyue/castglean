import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { AudioLinesIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  CaptureControls,
  CaptureSettings,
  useCaptureSettings,
} from "./capture-controls";
import { ListenClipList } from "./clip-list";
import { ClipPlayer, useListenPlayer } from "./player";
import {
  type Control,
  type Snapshot,
  target,
  useListenSession,
} from "./session";
import { ListenError, processing } from "./status";

export function ListenWindow() {
  const { snapshot, offline, control, fault } = useListenSession();
  if (snapshot?.owner !== "listen")
    return (
      <main className="p-4 text-sm" role="status">
        {offline ? (
          <Trans>无法连接工作室，正在重试…</Trans>
        ) : snapshot === undefined ? (
          <Trans>正在连接工作室…</Trans>
        ) : (
          <Trans>请回工作室查看录音。</Trans>
        )}
      </main>
    );
  return (
    <Recorder
      key={snapshot.ticket}
      snapshot={snapshot}
      control={control}
      offline={offline}
      fault={fault}
    />
  );
}

function Recorder({
  snapshot,
  control,
  offline,
  fault,
}: {
  snapshot: Snapshot;
  control: Control;
  offline: boolean;
  fault?: { code: string; source?: string };
}) {
  const { ticket, capture, clips, capacity } = snapshot;
  const { t } = useLingui();
  const player = useListenPlayer(ticket);
  const [selected, setSelected] = useState("");
  const clip = clips.find((item) => item.id === selected) ?? clips.at(-1);
  const [confirm, setConfirm] = useState<"discard" | "delete">();
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const initiating = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const finishButton = useRef<HTMLButtonElement>(null);
  const prev = useRef(snapshot);
  const config = useCaptureSettings(snapshot, fault?.code ?? clip?.error);
  const { ready, smart, isolate, output } = config;
  const locked = working || offline;
  const full = clips.length >= capacity;
  const pending = clips.filter(processing).length;
  const error = fault?.code ?? snapshot.error;
  const failedSource = fault ? fault.source : snapshot.source;
  const showError =
    !error?.startsWith("capture_") ||
    !failedSource ||
    failedSource === output?.[0];

  useEffect(() => {
    const prior = prev.current;
    prev.current = snapshot;
    if (!prior.capture && capture) {
      scroll.current?.scrollTo(0, 0);
      stopButton.current?.focus();
    }
    if (prior.capture && !capture) {
      const added = clips.find(
        (item) => !prior.clips.some((old) => old.id === item.id),
      );
      if (added) setSelected(added.id);
      scroll.current?.scrollTo(0, 0);
      (full || !ready ? finishButton : initiating).current?.focus();
    }
  }, [snapshot, capture, clips, full, ready]);

  const act: Control = async (action) => {
    if (lock.current) return null;
    lock.current = true;
    setWorking(true);
    setConfirm(undefined);
    try {
      // Release playback before asking the host to open any capture stream.
      await player.player.stop();
      const next = await control(action);
      if (!next) scroll.current?.scrollTo(0, 0);
      return next;
    } finally {
      lock.current = false;
      setWorking(false);
    }
  };

  function start(replace: string | null) {
    if (!output || !ready || capture || locked || (!replace && full)) return;
    void act({ kind: "start", source: output[0], smart, isolate, replace });
  }
  const done = t`结束采集并返回工作室`;
  const begin = full
    ? t`已录满 ${capacity} 段`
    : clip
      ? t`再录一句`
      : smart
        ? t`开始监听`
        : t`手动录制`;
  return (
    <main className="flex h-dvh min-w-0 flex-col overflow-hidden bg-background text-sm text-foreground">
      <header className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
        <h1
          data-tauri-drag-region=""
          className="flex min-h-7 min-w-0 flex-1 cursor-move items-center gap-1.5 pl-1 font-medium select-none"
        >
          <AudioLinesIcon className="pointer-events-none size-4" />
          <Trans>采集声音</Trans>
        </h1>
        <span className="text-xs text-muted-foreground tabular-nums">
          {clips.length} / {capacity}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          title={done}
          aria-label={done}
          disabled={working}
          onClick={() => act({ kind: "finish" })}
        >
          <XIcon />
        </Button>
      </header>
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        ref={scroll}
      >
        <div className="grid min-w-0 grid-cols-1 gap-2 px-3 py-2">
          {offline && (
            <p role="alert" className="text-xs">
              <Trans>连接中断，正在重试。仍可尝试停止或关闭小窗。</Trans>
            </p>
          )}
          {showError && (
            <CaptureError code={error} microphone={config.mode === "mic"} />
          )}
          <CaptureSettings
            key={capture?.id ?? "idle"}
            ticket={ticket}
            config={config}
            readOnly={!!capture}
            hasClips={!!clip}
            working={locked}
          />
          {capture ? (
            <CaptureControls
              capture={capture}
              working={working}
              offline={offline}
              pending={pending}
              reading={config.mode === "mic" && config.prompt}
              act={act}
              stopButton={stopButton}
            />
          ) : (
            (!output || !config.needsModel) && (
              <Button
                variant={clip ? "outline" : "default"}
                size={clip ? "sm" : "default"}
                ref={initiating}
                disabled={locked || !ready || full}
                onClick={() => start(null)}
              >
                {begin}
              </Button>
            )
          )}
        </div>
        {!capture && clip && (
          <>
            <ListenClipList
              clips={clips}
              active={clip.id}
              disabled={locked}
              onSelect={(id) => {
                void player.player.stop();
                setSelected(id);
                setConfirm(undefined);
              }}
            />
            <div className="grid min-w-0 grid-cols-1 gap-1.5 px-3 py-2 text-xs">
              <ClipPlayer clip={clip} player={player} disabled={locked}>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || !ready}
                  onClick={() => start(clip.id)}
                >
                  <Trans>重录本段</Trans>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => setConfirm("delete")}
                >
                  <Trans>删除本段</Trans>
                </Button>
              </ClipPlayer>
              {clip.interrupted && (
                <p>
                  <Trans>录制中断，请回听并核对首尾。</Trans>
                </p>
              )}
              {clip.limited && (
                <p>
                  <Trans>录制已达到 60 秒上限。</Trans>
                </p>
              )}
              {clip.error?.startsWith("asr_") ? (
                <p>
                  <Trans>未能自动转写，完成采集后可在工作室填写逐字稿。</Trans>
                </p>
              ) : (
                <ListenError code={clip.error} />
              )}
              {processing(clip) ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={locked}
                  onClick={() => act({ kind: "cancel", ...target(clip) })}
                >
                  <Trans>取消处理</Trans>
                </Button>
              ) : (
                !clip.isolated &&
                config.isolationReady && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={locked}
                    onClick={() => act({ kind: "retry", ...target(clip) })}
                  >
                    <Trans>提取人声</Trans>
                  </Button>
                )
              )}
            </div>
          </>
        )}
        {!capture && !clip && (
          <p className="px-3 pb-2 text-xs text-muted-foreground">
            <Trans>
              录音只在本次会话中保留。回工作室选段保存，退出应用会清除未保存的录音。
            </Trans>
          </p>
        )}
      </div>
      {!capture && (
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t px-3 py-2">
          {confirm && clip ? (
            <>
              <p className="flex-1 text-xs" role="alert">
                {confirm === "delete"
                  ? t`删除这段录音？`
                  : t`放弃本次所有录音？`}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirm(undefined)}
              >
                <Trans>取消</Trans>
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={locked}
                onClick={() =>
                  act(
                    confirm === "delete"
                      ? { kind: "delete", ...target(clip) }
                      : { kind: "discard" },
                  )
                }
              >
                <Trans>确认</Trans>
              </Button>
            </>
          ) : (
            <>
              {clip && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  onClick={() => setConfirm("discard")}
                >
                  <Trans>放弃本次</Trans>
                </Button>
              )}
              <Button
                ref={finishButton}
                className="ml-auto"
                variant={clip ? "default" : "ghost"}
                size="sm"
                title={done}
                disabled={working}
                onClick={() => act({ kind: "finish" })}
              >
                {clip ? t`完成采集` : t`回工作室`}
              </Button>
            </>
          )}
        </footer>
      )}
    </main>
  );
}

function CaptureError({
  code,
  microphone,
}: {
  code?: string | null;
  microphone: boolean;
}) {
  const { t } = useLingui();
  if (microphone && code) {
    const message = {
      capture_permission: t`请在系统设置中允许织声使用麦克风，然后重试。`,
      capture_unavailable: t`麦克风不可用，请检查连接或重新选择设备。`,
      capture_unsupported: t`不支持此麦克风，请选择其他输入设备。`,
      capture_silent: t`没有录到声音。请检查麦克风和输入音量。`,
    }[code];
    if (message)
      return (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      );
  }
  return <ListenError code={code} />;
}

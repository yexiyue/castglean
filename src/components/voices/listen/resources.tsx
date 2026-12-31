import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useState } from "react";
import { TaskProgress } from "@/components/task-progress";
import { Button } from "@/components/ui/button";
import { commands, type ResourceState } from "@/lib/bindings";
import {
  formatBytes,
  resourceLabel,
  resourceProgress,
  stateLabel,
  variantOf,
} from "@/lib/models";
import { useListenRead } from "./session";
import { ListenError } from "./status";

function preparing(data: { state: ResourceState }) {
  return stateLabel(data.state).kind === "busy";
}
export function useDialogue(ticket: string) {
  const result = useListenRead(
    useCallback(() => commands.listenDialogue(ticket), [ticket]),
    preparing,
  );
  const refresh = result.refresh;
  useEffect(() => {
    const check = () => {
      if (result.data?.state !== "Ready") refresh();
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [refresh, result.data]);
  return result;
}

export function DialoguePlan({
  ticket,
  dialogue,
  onOriginal,
}: {
  ticket: string;
  dialogue: ReturnType<typeof useDialogue>;
  onOriginal: () => void;
}) {
  const { data, error, refresh } = dialogue;
  const { t, i18n } = useLingui();
  const [pending, setPending] = useState(false);
  const [fault, setFault] = useState<string>();
  const busy = data && preparing(data);
  const progress = data && resourceProgress(data.state);
  async function prepare() {
    if (!data || pending) return;
    setPending(true);
    setFault(undefined);
    try {
      if (busy) await commands.listenCancelPrepare(ticket);
      else await commands.listenPrepare(ticket, data.fingerprint);
    } catch (e) {
      setFault(typeof e === "string" ? e : "prepare_failed");
    } finally {
      refresh();
      setPending(false);
    }
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5 text-xs">
      {data ? (
        <>
          <p>
            <Trans>提取人声可减弱背景音乐，需要本地模型。</Trans>
          </p>
          <p className="wrap-anywhere text-muted-foreground">
            {data.source} · {formatBytes(data.size_bytes)} · {data.license}
          </p>
          {progress ? (
            <TaskProgress
              label={`Bandit v2 · ${i18n._(progress.label)}`}
              name={t`模型准备进度`}
              current={progress.current}
              total={progress.total}
              unit={progress.unit}
              paused={progress.paused}
            />
          ) : (
            <p role="status">Bandit v2 · {i18n._(resourceLabel(data.state))}</p>
          )}
          <Button
            className="h-auto min-h-7 whitespace-normal"
            size="sm"
            variant={busy ? "outline" : "default"}
            disabled={pending}
            onClick={prepare}
          >
            {busy
              ? t`取消准备`
              : variantOf(data.state) === "Paused"
                ? t`继续准备`
                : t`确认下载（${formatBytes(data.download_bytes)}）`}
          </Button>
          <ListenError code={fault} />
        </>
      ) : error ? (
        <>
          <p role="alert">
            <Trans>无法检查人声模型，请重试或使用原声。</Trans>
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>
            <Trans>重新检查</Trans>
          </Button>
        </>
      ) : (
        <p role="status">
          <Trans>正在检查人声模型…</Trans>
        </p>
      )}
      <Button size="sm" variant="outline" onClick={onOriginal}>
        <Trans>跳过提取，使用原声</Trans>
      </Button>
    </div>
  );
}

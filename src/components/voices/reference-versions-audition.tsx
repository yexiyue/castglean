import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import { commands, type ReferenceVersion } from "@/lib/bindings";
import { AuditionPanel } from "./audition-panel";
import { useReferenceAuditions } from "./reference-versions-state";
import { StudioJobFeedback } from "./studio-job-feedback";

export function ReferenceAudition({
  id,
  version,
  studio,
  disabled,
  setPending,
  onConfirm,
}: {
  id: string;
  version: ReferenceVersion;
  studio: VoiceStudio;
  disabled: boolean;
  setPending: (pending: boolean) => void;
  onConfirm: (candidate: string) => void;
}) {
  const { t } = useLingui();
  const [auditions, setAuditions] = useReferenceAuditions();
  const key = JSON.stringify([id, version.id]);
  const candidate = auditions[key];
  const [open, setOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const [heard, setHeard] = useState<string>();
  const ready = studio.candidates.find((item) => item.id === candidate);
  const busy = disabled || studio.pending || preparing;
  async function prepare() {
    setPreparing(true);
    setPending(true);
    setError("");
    try {
      if (!ready) {
        const next = await commands.prepareReferenceVersion(id, version.id);
        setAuditions((previous) => ({ ...previous, [key]: next }));
        await studio.refresh();
      }
      setOpen(true);
    } catch (cause) {
      setError(
        cause === "candidate budget exceeded; discard a candidate first"
          ? t`试听候选已满。请到创建音色页移除不需要的候选后重试。`
          : t`无法准备试听。请检查录音并重新读取候选。`,
      );
    } finally {
      setPreparing(false);
      setPending(false);
    }
  }
  async function heardResult(job: number, owner: string) {
    try {
      await commands.markClonePreviewPlayed(job);
      setHeard(owner);
      setError("");
    } catch {
      setError(t`试听播放未能登记。请再次播放合成结果。`);
    }
  }
  return (
    <section className="grid min-w-0 gap-3" data-testid="reference-audition">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          data-testid="reference-prepare"
          disabled={
            busy || studio.loading || studio.refreshing || studio.loadError
          }
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : void prepare())}
        >
          {preparing ? t`正在准备试听…` : open ? t`收起试听` : t`合成试听`}
        </Button>
        {!version.confirmed && (
          <p className="text-xs text-muted-foreground">
            <Trans>播放合成结果并确认听感后，可用于情绪映射。</Trans>
          </p>
        )}
      </div>
      {studio.loadError && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p>
            <Trans>未能读取试听候选和任务。</Trans>
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || studio.refreshing}
            onClick={() => {
              setError("");
              studio.retryLoad();
            }}
          >
            <Trans>重新读取候选</Trans>
          </Button>
        </div>
      )}
      {error && !studio.loadError && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {open && ready && !studio.loadError && (
        <>
          <AuditionPanel
            studio={studio}
            voice={{ kind: "candidate", id: ready.id }}
            referenceText={version.transcript}
            duration={version.duration}
          />
          {studio.jobs.map((job) => {
            const request = job.request;
            if (
              request.kind !== "audition" ||
              request.voice.kind !== "candidate" ||
              request.voice.id !== ready.id
            )
              return null;
            return (
              <StudioJobFeedback
                key={job.id}
                job={job}
                busy={busy}
                onStarted={() => void heardResult(job.id, ready.id)}
                onCancel={() =>
                  void studio.run(() => commands.cancelVoiceJob(job.id))
                }
                onRetry={() =>
                  void studio.start(
                    request,
                    studio.originForJob(job.id),
                    studio.scopeForJob(job.id),
                    job.id,
                  )
                }
              />
            );
          })}
          {!version.confirmed && (
            <Button
              size="sm"
              className="justify-self-start"
              disabled={busy || heard !== ready.id}
              data-testid="reference-confirm"
              onClick={() => onConfirm(ready.id)}
            >
              <Trans>确认听感</Trans>
            </Button>
          )}
        </>
      )}
      {open && !ready && !preparing && !studio.loadError && (
        <p role="alert">
          <Trans>未找到试听候选。请收起后重新准备试听。</Trans>
        </p>
      )}
    </section>
  );
}

import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { ModelEntry } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { cloneModelCode } from "@/lib/clone-analytics";
import { useWorkspaceState } from "@/lib/desktop-session";
import { synthesisDeviceLabel } from "@/lib/models";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { cn } from "@/lib/utils";
import { CloneResultActions, useCloneReviews } from "./clone-results";
import { StudioJobFeedback } from "./studio-job-feedback";
import { useVoicePlayer } from "./voice-player";

export function StudioJobs({
  studio,
  scope,
  models,
  candidateId,
  inline = false,
  className,
}: {
  studio: VoiceStudio;
  scope: string;
  models?: ModelEntry[];
  candidateId?: string;
  inline?: boolean;
  className?: string;
}) {
  const player = useVoicePlayer();
  const operations = useStudioOperations();
  const clone =
    !!candidateId &&
    studio.candidates.some(
      (c) => c.id === candidateId && c.voice.origin.kind === "imported",
    );
  const [reviews, setReviews] = useCloneReviews(candidateId);
  const [preferred, setPreferred] = useWorkspaceState<number | null>(
    "voices",
    `clone-preference:${candidateId}`,
    null,
  );

  const [failedScope, setFailedScope] = useState<string | null>(null);
  async function runAction(action: () => Promise<unknown>): Promise<void> {
    setFailedScope(null);
    const completed = await studio.run(async () => {
      await action();
      return true;
    });
    if (!completed) setFailedScope(scope);
  }
  const jobs = studio.jobs.filter(
    (job) =>
      !(
        inline &&
        job.state === "Succeeded" &&
        job.candidate &&
        studio.candidates.some((candidate) => candidate.id === job.candidate)
      ) &&
      (candidateId
        ? job.request.kind === "audition" &&
          job.request.voice.kind === "candidate" &&
          job.request.voice.id === candidateId
        : studio.scopeForJob(job.id) === scope),
  );
  if (jobs.length === 0) return null;
  return (
    <div
      data-slot="voice-operation-results"
      className={cn("flex min-w-0 flex-col", className)}
    >
      {failedScope === scope && (
        <p role="alert" className="pb-2 text-xs text-destructive">
          <Trans>音色操作未完成</Trans>
        </p>
      )}
      <div className="flex min-w-0 flex-col divide-y divide-border/60">
        {jobs.map((job) => {
          const request = job.request;
          const preset =
            request.kind === "audition" && request.voice.kind === "preset"
              ? request.voice.voice
              : undefined;
          const model =
            request.kind === "audition"
              ? models?.find(
                  (entry) =>
                    entry.backend === request.backend &&
                    entry.model === request.model,
                )
              : undefined;
          const name = preset
            ? (model?.voice_catalog.find((voice) => voice.id === preset)
                ?.name ?? preset)
            : undefined;
          const other =
            clone && request.kind === "audition"
              ? jobs.find(
                  (item) =>
                    item.id !== job.id &&
                    reviews[item.id]?.heard &&
                    item.request.kind === "audition" &&
                    item.request.text === request.text &&
                    (item.request.backend !== request.backend ||
                      item.request.model !== request.model),
                )
              : undefined;
          const update = (value: (typeof reviews)[number]) => {
            if (value.sent && candidateId)
              operations.previews.feedback(candidateId);
            setReviews((old) => ({
              ...old,
              [job.id]: { ...old[job.id], ...value },
            }));
          };
          return (
            <StudioJobFeedback
              key={job.id}
              job={job}
              onStarted={
                clone
                  ? () => {
                      if (!reviews[job.id]?.heard) {
                        update({ heard: true });
                        void commands
                          .markClonePreviewPlayed(job.id)
                          .catch(() => setFailedScope(scope));
                      }
                      operations.previews.played(job, jobs);
                    }
                  : undefined
              }
              resultActions={
                clone && request.kind === "audition" ? (
                  <CloneResultActions
                    job={job}
                    review={reviews[job.id] ?? {}}
                    update={update}
                    other={other}
                    preferred={preferred === job.id}
                    prefer={() => {
                      if (other?.request.kind !== "audition") return;
                      setPreferred(job.id);
                      const model = cloneModelCode(request);
                      if (candidateId)
                        operations.previews.feedback(candidateId, model);
                      captureAnalyticsEvent("voice_clone_feedback_submitted", {
                        model,
                        rating: "up",
                        preferred_model: model,
                        compared_model: cloneModelCode(other.request),
                      });
                    }}
                  />
                ) : undefined
              }
              modelName={
                request.kind === "audition"
                  ? (model?.name ?? request.model) +
                    (clone ? ` · ${synthesisDeviceLabel(request.device)}` : "")
                  : undefined
              }
              busy={studio.pending}
              compact={
                name && request.kind === "audition"
                  ? {
                      name,
                      model: model?.name ?? request.model,
                    }
                  : undefined
              }
              onRetry={() =>
                void studio.start(
                  job.request,
                  studio.originForJob(job.id),
                  scope,
                  job.id,
                )
              }
              onCancel={() =>
                void runAction(() => commands.cancelVoiceJob(job.id))
              }
              onDismiss={() => {
                void runAction(async () => {
                  if (job.audio && player.activeId === job.audio)
                    await player.stop();
                  await commands.dismissVoiceJob(job.id);
                });
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

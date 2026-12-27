import { useState } from "react";
import { useCandidateMutation } from "@/hooks/use-candidate-mutation";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { CandidateView, CloneEntry } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { auditionIdentity } from "@/lib/studio-operations";
import { AuditionPanel } from "./audition-panel";
import { SavedCloneActions } from "./clone-application";
import { AddReferenceVersion } from "./reference-versions-add";
import { StudioJobs } from "./studio-jobs";
import { VoiceCandidateCard } from "./voice-candidate-card";
import { useVoicePlayer } from "./voice-player";

export function VoiceCandidate({
  candidate,
  studio,
  entry,
}: {
  entry: CloneEntry;
  candidate: CandidateView;
  studio: VoiceStudio;
}) {
  const player = useVoicePlayer();
  const operations = useStudioOperations();
  const resources = useModelResources("speech");
  // The host reserves this prefix for review-only candidates. This survives
  // a webview reload even if the temporary version-to-candidate map is gone.
  const review = candidate.id.startsWith("review-");
  const [added, setAdded] = useWorkspaceState(
    "voices",
    `reference-added:${candidate.id}`,
    false,
  );
  const canAddReference =
    !review &&
    !candidate.saved_id &&
    candidate.voice.origin.kind === "imported";
  const [auditionOpen, setAuditionOpen] = useState(canAddReference);
  const voice = { kind: "candidate", id: candidate.id } as const;
  const mutation = useCandidateMutation(
    candidate.id,
    candidate.voice.name,
    player.stop,
    entry,
  );
  const busy =
    studio.pending ||
    studio.loading ||
    studio.loadError ||
    !studio.desktop ||
    !!mutation.operation;
  return (
    <VoiceCandidateCard
      studioLayout
      referenceUse={review ? "review" : added ? "added" : undefined}
      saveAlternative={
        canAddReference ? (
          <AddReferenceVersion
            onAdded={() => {
              operations.previews.complete(candidate.id, true);
              setAdded(true);
            }}
            candidate={candidate}
            studio={studio}
            disabled={busy || mutation.auditionPending}
          />
        ) : undefined
      }
      footerActions={
        candidate.saved_id && candidate.voice.origin.kind === "imported" ? (
          <SavedCloneActions
            studio={studio}
            id={candidate.id}
            voiceId={candidate.saved_id}
          />
        ) : undefined
      }
      onOriginal={() => operations.previews.original(candidate.id)}
      unverified={
        candidate.voice.origin.kind === "imported" &&
        !studio.jobs.some(
          (job) =>
            job.state === "Succeeded" &&
            job.audio &&
            job.request.kind === "audition" &&
            job.request.voice.kind === "candidate" &&
            job.request.voice.id === candidate.id,
        )
      }
      candidate={candidate}
      auditionOpen={auditionOpen}
      onAuditionOpenChange={setAuditionOpen}
      busy={busy}
      mutationDisabled={mutation.auditionPending}
      action={mutation.operation?.busy ? mutation.operation.action : null}
      failure={
        mutation.saveFailed ? "save" : mutation.stopFailed ? "remove" : null
      }
      auditionResults={
        <StudioJobs
          studio={studio}
          scope={auditionIdentity(voice)}
          models={resources.entries}
          candidateId={candidate.id}
          inline
          className="border-t border-border/60 pt-2.5"
        />
      }
      onSave={() => void mutation.save()}
      onRemove={mutation.remove}
    >
      <AuditionPanel
        studio={studio}
        voice={voice}
        collapseSettings={candidate.voice.origin.kind === "imported"}
        referenceText={
          candidate.voice.origin.kind === "imported"
            ? candidate.voice.transcript
            : undefined
        }
        duration={candidate.voice.duration}
        onSubmitted={() => setAuditionOpen(false)}
      />
    </VoiceCandidateCard>
  );
}

import { useCandidateMutation } from "@/hooks/use-candidate-mutation";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { CandidateView } from "@/lib/bindings";
import { auditionIdentity } from "@/lib/studio-operations";
import { AuditionPanel } from "./audition-panel";
import { StudioJobs } from "./studio-jobs";
import { VoiceCandidateCard } from "./voice-candidate-card";
import { useVoicePlayer } from "./voice-player";

export function VoiceCandidate({
  candidate,
  studio,
}: {
  candidate: CandidateView;
  studio: VoiceStudio;
}) {
  const player = useVoicePlayer();
  const voice = { kind: "candidate", id: candidate.id } as const;
  const mutation = useCandidateMutation(
    candidate.id,
    candidate.voice.name,
    player.stop,
  );
  return (
    <VoiceCandidateCard
      studioLayout
      candidate={candidate}
      busy={
        studio.pending ||
        studio.loading ||
        studio.loadError ||
        !studio.desktop ||
        !!mutation.operation
      }
      mutationDisabled={mutation.auditionPending}
      action={mutation.operation?.busy ? mutation.operation.action : null}
      failure={
        mutation.saveFailed ? "save" : mutation.stopFailed ? "remove" : null
      }
      auditionResults={
        <StudioJobs
          studio={studio}
          scope={auditionIdentity(voice)}
          candidateId={candidate.id}
        />
      }
      onSave={() => void mutation.save()}
      onRemove={mutation.remove}
    >
      <AuditionPanel
        studio={studio}
        voice={voice}
        duration={candidate.voice.duration}
      />
    </VoiceCandidateCard>
  );
}

import type {
  BindingStateView_Serialize,
  BindingTarget,
  ChapterAudioDeviceChoice,
  Character,
  ModelEntry,
  StudioRequest,
  SuggestedVoiceView,
  VoiceRef,
} from "@/lib/bindings";
import { auditionDevice } from "./voice-assignment";

/** Shared audition text for preset voices across the character center. */
export const AUDITION_TEXT =
  "你好，欢迎收听今天的故事。山风吹过松林，星光照亮归途。";

export function characterDisplayLabel(
  characters: Character[],
  id: string,
  fallback: string,
): string {
  const character = characters.find((item) => item.id === id);
  if (!character) return `${fallback} (${id})`;
  return characters.some(
    (item) => item.id !== id && item.displayName === character.displayName,
  )
    ? `${character.displayName} (${id})`
    : character.displayName;
}

export function voiceLabel(voice: VoiceRef): string {
  return voice.kind === "library"
    ? voice.id
    : `${voice.backend} / ${voice.model} / ${voice.voice}`;
}

export function sameTarget(a: BindingTarget, b: BindingTarget): boolean {
  return a.kind === "narrator"
    ? b.kind === "narrator"
    : b.kind === "character" && a.character_id === b.character_id;
}

export function sameVoice(a: VoiceRef, b: VoiceRef): boolean {
  return a.kind === "library"
    ? b.kind === "library" && a.id === b.id
    : b.kind === "preset" &&
        a.backend === b.backend &&
        a.model === b.model &&
        a.voice === b.voice;
}

export function isBoundCandidate(
  binding: BindingStateView_Serialize | null | undefined,
  candidate: SuggestedVoiceView,
): boolean {
  return (
    binding?.validity === "valid" &&
    !!binding.voice &&
    candidate.validity === "valid" &&
    sameVoice(binding.voice, candidate.voice)
  );
}

function modelEntry(models: ModelEntry[], voice: VoiceRef) {
  if (voice.kind !== "preset") return undefined;
  return models.find(
    (model) => model.backend === voice.backend && model.model === voice.model,
  );
}

/** A preset voice can audition only when its model is ready with a device. */
export function presetPlayable(models: ModelEntry[], voice: VoiceRef): boolean {
  if (voice.kind === "library") return true;
  const entry = modelEntry(models, voice);
  return entry?.resource === "Ready" && entry.available_devices.length > 0;
}

/**
 * Play one voice reference through the shared player: library voices stream
 * their reference audio, preset voices start a real audition synthesis job.
 */
export function playVoiceRef({
  voice,
  studio,
  player,
  models,
  text,
  scope,
  clone,
  version,
  book,
  device: preferredDevice,
}: {
  book?: Extract<StudioRequest, { kind: "audition" }>["book"];
  device?: ChapterAudioDeviceChoice | null;
  clone?: ModelEntry;
  version?: string;
  voice: VoiceRef;
  studio: {
    run: (operation: () => Promise<void>) => Promise<void>;
    start: (
      request: Extract<StudioRequest, { kind: "audition" }>,
      origin: null,
      scope?: string,
    ) => void;
  };
  player: { playReference: (id: string, label: string) => Promise<void> };
  models: ModelEntry[];
  text?: string;
  scope?: string;
}): void {
  if (voice.kind === "library" && !clone) {
    void studio.run(() => player.playReference(voice.id, voice.id));
    return;
  }
  const entry = voice.kind === "library" ? clone : modelEntry(models, voice);
  if (entry?.resource !== "Ready") return;
  const device =
    voice.kind === "library" || preferredDevice
      ? auditionDevice(entry, preferredDevice)
      : entry.available_devices[0];
  if (!device) return;
  void studio.start(
    {
      kind: "audition",
      backend: entry.backend,
      model: entry.model,
      device,
      voice:
        voice.kind === "library"
          ? { kind: "library", id: voice.id, ...(version ? { version } : {}) }
          : { kind: "preset", voice: voice.voice },
      ...(book ? { book } : {}),
      text: text ?? AUDITION_TEXT,
      style: null,
    },
    null,
    scope,
  );
}

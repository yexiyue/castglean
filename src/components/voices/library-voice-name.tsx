import { useLingui } from "@lingui/react/macro";
import { useVoiceLibrary } from "@/hooks/use-voice-library";

/** The current display name is a label only. Playback uses the saved recording. */
export function LibraryVoiceName({ id }: { id: string }) {
  const { t } = useLingui();
  const { voices } = useVoiceLibrary(id);
  const name = voices.find((voice) => voice.id === id)?.name;
  return <span title={id}>{name ?? t`本地音色库`}</span>;
}

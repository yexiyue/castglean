import { Channel } from "@tauri-apps/api/core";
import { commands, type OfficialPackageProgress } from "./bindings";

/** A request owns its channel until it settles. An abort can race a cached result. */
export async function retrieveOfficialPackages(
  ids: string[],
  signal: AbortSignal,
  report: (event: OfficialPackageProgress) => void,
  onCancelFailed: () => void,
) {
  signal.throwIfAborted();
  const request = crypto.randomUUID();
  const channel = new Channel<OfficialPackageProgress>();
  let active = true;
  channel.onmessage = (event) => {
    if (active && !signal.aborted) report(event);
  };
  const cancel = () => {
    void commands.cancelOfficialVoiceDownload(request).catch(() => {
      if (active) onCancelFailed();
    });
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const files = await commands.officialVoicePackages(ids, request, channel);
    if (!signal.aborted) return files;
    await commands.releaseVoiceSelection(files.id);
    return null;
  } finally {
    active = false;
    signal.removeEventListener("abort", cancel);
  }
}

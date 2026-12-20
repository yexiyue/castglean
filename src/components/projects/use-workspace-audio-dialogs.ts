import { useCallback, useRef, useState } from "react";

/** Settings follow the book. A generation check belongs to the chapter that opened it. */
export function useWorkspaceAudioDialogs(chapterId: string, visible: boolean) {
  const audioDialogTrigger = useRef<HTMLElement | false | null>(null);
  const [audioDialog, setAudioDialog] = useState<{
    chapterId: string;
    view: "settings" | "check";
  } | null>(null);
  const activeAudioDialog =
    audioDialog &&
    visible &&
    (audioDialog.view === "settings" || audioDialog.chapterId === chapterId)
      ? audioDialog.view
      : null;

  function showAudioDialog(
    view: "settings" | "check",
    trigger = document.activeElement,
  ) {
    if (!activeAudioDialog)
      audioDialogTrigger.current =
        trigger instanceof HTMLElement && trigger !== document.body
          ? trigger
          : null;
    setAudioDialog({ chapterId: chapterId, view });
  }

  function closeAudioDialogFor(action: () => void) {
    audioDialogTrigger.current = false;
    setAudioDialog(null);
    action();
  }

  const dismissSettings = useCallback(() => setAudioDialog(null), []);
  return {
    activeAudioDialog,
    audioDialogTrigger,
    setAudioDialog,
    showAudioDialog,
    closeAudioDialogFor,
    dismissSettings:
      activeAudioDialog === "settings" ? dismissSettings : undefined,
  };
}

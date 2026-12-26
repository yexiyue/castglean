// Actual components in an isolated React root; never sends IPC or modifies a project.
import { AssistantRuntimeProvider, useLocalRuntime } from "@assistant-ui/react";
import { I18nProvider } from "@lingui/react";
import { i18n } from "@lingui/core";
import { HotkeysProvider, useHotkey } from "@tanstack/react-hotkeys";
import { StrictMode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { SessionInput } from "../../src/components/assistant-ui/input/session-input";
import { ChapterAudioTrack } from "../../src/components/projects/chapter-audio-track";
import { ChapterPlaybackControls } from "../../src/components/projects/chapter-playback-bar";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../src/components/ui/dialog";
import { usePlaybackQueue } from "../../src/hooks/use-playback-queue";
import { commands } from "../../src/lib/bindings";
import { appHotkeys } from "../../src/lib/hotkeys";
import { messages as sourceMessages } from "../../src/locales/zh/messages.po";

function HotkeyComposer({ index, onSend }: { index: number; onSend: () => Promise<void> }) {
  const runtime = useLocalRuntime({ run: async () => ({ content: [] }) });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <SessionInput label={`hotkeys-${index}`} placeholder="" value="draft" onChange={() => {}} disabled={false} active={false} onSend={onSend} onStop={async () => {}} />
    </AssistantRuntimeProvider>
  );
}

export async function checkHotkeys() {
  const initialLocale = i18n.locale;
  i18n.loadAndActivate({ locale: "zh", messages: sourceMessages });
  const results: string[] = [];
  const node = document.createElement("div"); document.body.append(node);
  const root = createRoot(node);
  const original = { summaries: commands.chapterAudioSummaries, edit: commands.chapterAudioArrangementEdit };
  const listening = {
    label: "Play", disabled: false, preparing: false, running: false, issue: null,
    prepareVoices: undefined, analysisReady: false, settingsSaveFailed: false,
    start: () => { throw new Error("Unexpected production during keyboard navigation"); },
  };
  const sent = [0, 0]; let toggles = 0; let edits = 0;
  let setVisible: (v: boolean) => void;
  let setDialog: (v: boolean) => void;
  const status = { run: { id: "hotkeys-test", status: "succeeded", currentIndex: null },
    units: [0, 1].map(index => ({ index, mediaId: `test-${index}`, durationMs: 1000, status: "done", range: { start: index, end: index + 1 } })),
    arrangement: { revision: 0, stale: false, pauses: [{ afterIndex: 0, durationMs: 500 }], canUndo: false } };
  commands.chapterAudioSummaries = async () => [];
  commands.chapterAudioArrangementEdit = async () => { edits++; return status.arrangement; };
  function Harness() {
    const [visible, updateVisible] = useState(true); setVisible = updateVisible;
    const [open, updateOpen] = useState(false); setDialog = updateOpen;
    const trackPlayer = { state: { active: true, playing: false, time: 0.5, duration: 2, fromIndex: 0, toIndex: 1, unit: { index: 0, range: { start: 0, end: 1 } }, failed: false }, seek: () => {} } as any;
    const queue = usePlaybackQueue(trackPlayer);
    useHotkey(appHotkeys["workspace.toggleDirectory"], () => toggles++, { enabled: visible });
    return <>
      <button type="button" data-test-outside>outside</button>
      {[0, 1].map(index => <HotkeyComposer key={index} index={index} onSend={async () => { sent[index]++; }} />)}
      <Dialog open={open} onOpenChange={updateOpen}><DialogContent><DialogHeader><DialogTitle>Hotkeys test</DialogTitle></DialogHeader></DialogContent></Dialog>
      <ChapterAudioTrack listening={listening} chapterId="chapter" onViewRun={() => {}} audio={{ desktop: true, projectId: "test", status, starting: false } as any} player={trackPlayer} queue={queue} chapterTitle="Chapter" selectedSegmentId={null} pauseContainer={null} requestedPause={null} onPauseSelect={async () => true} onPauseCommitted={() => {}} onStart={() => {}} onLocate={() => {}} />
      <ChapterPlaybackControls player={{ state: { active: true, playing: false, time: 0.5, duration: 2, unit: { index: 0, range: { start: 0, end: 1 } }, target: { projectId: "test", chapterId: "chapter", chapterTitle: "Chapter", runId: "run" } }, seek: () => {}, toggle: () => {}, stop: () => {} } as any} onReturn={() => {}} />
    </>;
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  const check = (ok: boolean, name: string) => { if (!ok) throw new Error(name); results.push(name); };
  const press = (target: EventTarget, key: string, extra = {}) => {
    const init = { key, code: key === "Enter" ? "Enter" : key === "Escape" ? "Escape" : "KeyB", bubbles: true, cancelable: true, metaKey: true, ...extra };
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  };
  try {
    flushSync(() => root.render(<StrictMode><I18nProvider i18n={i18n}><HotkeysProvider appHotkeys={appHotkeys} scope="hotkeys-test" exclusive defaultOptions={{ platform: "mac" }}><Harness /></HotkeysProvider></I18nProvider></StrictMode>));
    await settle();
    const inputs = node.querySelectorAll("textarea");
    const outside = node.querySelector<HTMLButtonElement>("[data-test-outside]")!;
    const progress = node.querySelector<HTMLInputElement>('input[aria-label="播放进度"]')!;
    check(!!progress && progress.min === "0" && progress.max === "2" && progress.step === "0.1" && progress.getAttribute("aria-valuetext") === "0:00 / 0:02", "playback slider exposes name, range, step and time");
    outside.focus(); press(outside, "Enter"); await settle();
    check(sent[0] === 0 && sent[1] === 0, "outside focus never sends a draft");
    inputs[0].focus(); press(inputs[0], "Enter"); await settle();
    check(sent[0] === 1 && sent[1] === 0, "focused input sends once under StrictMode");
    inputs[1].focus(); press(inputs[1], "Enter"); await settle();
    check(sent[0] === 1 && sent[1] === 1, "two mounted inputs remain isolated");
    inputs[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey: true, bubbles: true, cancelable: true }));
    await settle();
    inputs[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey: true, repeat: true, bubbles: true, cancelable: true }));
    await settle();
    inputs[1].dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", metaKey: true, bubbles: true }));
    check(sent[1] === 2, "holding send shortcut emits only one message");
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { key: "Process" }]) { press(inputs[1], "Enter", extra); await settle(); check(sent[1] === 2, `IME filter ${JSON.stringify(extra)}`); }
    inputs[1].dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    press(inputs[1], "Enter"); await settle();
    check(sent[1] === 2, "composition lifecycle, isComposing, 229 and Process block sending");
    inputs[1].dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    press(inputs[1], "Enter"); await settle(); check(sent[1] === 3, "sending resumes after compositionend");
    outside.focus();
    outside.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", metaKey: true, bubbles: true })); await settle();
    outside.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", metaKey: true, repeat: true, bubbles: true })); await settle();
    outside.dispatchEvent(new KeyboardEvent("keyup", { key: "b", code: "KeyB", metaKey: true, bubbles: true }));
    check(toggles === 1, "panel shortcut fires once even while held");
    press(outside, "b", { metaKey: false, ctrlKey: true }); await settle(); check(toggles === 1, "mac Control does not match Mod");
    flushSync(() => setVisible(false)); press(outside, "b"); await settle(); check(toggles === 1, "hidden workspace shortcut is disabled");
    flushSync(() => { setVisible(true); setDialog(true); }); await settle();
    press(document.activeElement!, "b"); await settle(); check(toggles === 1, "dialog suspends outer shortcuts");
    press(document.activeElement!, "Escape", { metaKey: false });
    const closeDeadline = Date.now() + 5000;
    while (document.querySelector('[role="dialog"] [data-slot="dialog-title"]')?.textContent?.includes("Hotkeys test") && Date.now() < closeDeadline) await settle();
    check(!document.querySelector('[role="dialog"] [data-slot="dialog-title"]')?.textContent?.includes("Hotkeys test"), "dialog Escape closes normally");
    outside.focus(); press(outside, "b"); await settle(); check(toggles === 2, "dialog close restores shortcuts");
    const track = node.querySelector<HTMLButtonElement>('button[data-action="toggle-clip-track"][aria-expanded="false"]');
    check(!!track, "the collapsed audio track can be opened");
    track?.click();
    await settle();
    const handle = node.querySelector('[role="slider"][aria-label="片段 1 后的停顿时长"]');
    if (!handle) throw new Error("audio track did not render its pause handle");
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 100, pointerId: 1 })); await settle();
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 140, pointerId: 1 }));
    press(outside, "b"); await settle(); check(toggles === 2, "actual audio drag suspends shortcuts");
    press(outside, "Escape", { metaKey: false }); await settle();
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 140, pointerId: 1 })); await settle();
    check(edits === 0, "Escape cancels audio drag without committing");
    press(outside, "b"); await settle(); check(toggles === 3, "audio drag cancellation restores shortcuts");
    return results;
  } finally {
    flushSync(() => root.unmount()); node.remove();
    if (initialLocale) i18n.activate(initialLocale);
    commands.chapterAudioSummaries = original.summaries;
    commands.chapterAudioArrangementEdit = original.edit;
  }
}

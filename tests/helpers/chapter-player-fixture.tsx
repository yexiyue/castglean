import { createElement, StrictMode } from "react";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { messages } from "../../src/locales/zh/messages.po";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { commands, type ChapterAudioStatusView_Serialize as StatusView } from "../../src/lib/bindings";
import { useBatchPlayback } from "../../src/hooks/use-batch-playback";
import { useBufferedPlayback } from "../../src/hooks/use-buffered-playback";
import { useChapterPlayer } from "../../src/hooks/use-chapter-player";
import { usePlaybackQueue, type QueueWorkspace } from "../../src/hooks/use-playback-queue";
import { chapterPlaybackPlan } from "./chapter-playback-plan";

/** Media load resets paused synchronously, as browsers do when switching sources. */
class TestAudio extends EventTarget {
  muted = false;
  paused = true;
  currentTime = 0;
  src = "";
  preload = "";
  playCalls = 0;
  load() {
    this.paused = true;
    this.currentTime = 0;
  }
  play() {
    this.playCalls++;
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  removeAttribute() {
    this.src = "";
  }
}

export function mountPlayer(real = false, workspace?: QueueWorkspace) {
  if (workspace && !i18n.locale) i18n.loadAndActivate({ locale: "zh", messages });
  const originalAudio = window.Audio;
  const originalPrepare = commands.chapterAudioPlayback;
  let current: StatusView | null = null;
  commands.chapterAudioPlayback = async (_project, runId, fromIndex, clipOnly) =>
    chapterPlaybackPlan(current, runId, fromIndex, clipOnly);
  const internals = window.__TAURI_INTERNALS__;
  window.__TAURI_INTERNALS__ = {
    ...internals,
    convertFileSrc: (id: string) => {
      if (!real) return `https://chapter-audio.localhost/${id}`;
      const frames = id.startsWith("silence") ? 12000 : 28800;
      const buffer = new ArrayBuffer(44 + frames * 2); const view = new DataView(buffer);
      const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); view.setUint32(4, 36 + frames * 2, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24000, true); view.setUint32(28, 48000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, frames * 2, true);
      if (!id.startsWith("silence")) for (let i = 0; i < frames; i++) view.setInt16(44 + i * 2, Math.sin(i / 24000 * 440 * Math.PI * 2) * 2000, true);
      return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
    },
  };
  const elements: TestAudio[] = [];
  // The older element keeps its source until a prepared neighbor takes over.
  const currentMedia = () => elements.find(element => element.src) ?? elements.at(-1);
  if (real) { window.Audio = function () { const element = new originalAudio(); element.muted = true; elements.push(element as unknown as TestAudio); return element; } as unknown as typeof Audio; }
  else window.Audio = class extends TestAudio {
    constructor() {
      super();
      elements.push(this);
    }
  } as unknown as typeof Audio;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let player: ReturnType<typeof useChapterPlayer>;
  let batch: ReturnType<typeof useBatchPlayback>;
  let queue: ReturnType<typeof usePlaybackQueue>;
  function QueueProbe() {
    queue = usePlaybackQueue({ ...player, playBatchChapter: batch.playChapter }, workspace);
    return null;
  }
  function Harness({ status }: { status: StatusView | null }) {
    player = useChapterPlayer(status);
    batch = useBatchPlayback(player);
    useBufferedPlayback(player, batch.cursor);
    return workspace ? <I18nProvider i18n={i18n}><QueueProbe /></I18nProvider> : null;
  }
  return {
    choose: (id: string) => queue.choose(id),
    choiceError: () => queue.rowError?.id ?? null,
    canResume: (id: string) => queue.management?.resumable.has(id),
    resumeChapter: (id: string) => queue.management?.act(id, "resume"),
    latestMedia: () => elements.at(-1),
    render(status: StatusView | null) {
      current = status;
      flushSync(() => root.render(createElement(StrictMode, null, createElement(Harness, { status }))));
    },
    async call(method: "start" | "seek" | "toggle" | "stop" | "retry", value?: number, clipOnly = false) {
      let result: unknown;
      flushSync(() => {
        result = method === "start"
          ? player.start(value!, undefined, { clipOnly })
          : player[method](value!);
      });
      await result;
      flushSync(() => {});
    },
    resumeBookmark(unitIndex: number, offsetMs: number) {
      return player.start(unitIndex, undefined, { offsetMs, follow: true, continueBook: true });
    },
    follow() { flushSync(() => batch.follow("p","batch")); },
    followPrepared: (chapterId:string,index:number) => flushSync(()=>batch.followPrepared("p","batch",index,chapterId)),
    batchCursor: () => batch.cursor,
    pauseBatch() { flushSync(() => batch.pause()); },
    resumeBatch() { flushSync(() => batch.resume()); },
    event(type: string) {
      flushSync(() => currentMedia()?.dispatchEvent(new Event(type)));
    },
    snapshot() {
      const audio = currentMedia();
      return { ...player.state, paused: audio?.paused, currentTime: audio?.currentTime, src: audio?.src, playCalls: audio?.playCalls };
    },
    dispose() {
      const audio = currentMedia();
      flushSync(() => root.unmount());
      container.remove();
      window.Audio = originalAudio;
      commands.chapterAudioPlayback = originalPrepare;
      window.__TAURI_INTERNALS__ = internals;
      return { paused: audio?.paused, src: audio?.src };
    },
  };
}

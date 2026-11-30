import { useLingui } from "@lingui/react/macro";
import { hints } from "driver.js/hints";
import { useEffect, type RefObject } from "react";
import type { BookAudioChange } from "@/lib/bindings";
import "driver.js/dist/hints.css";
import "./chapter-playback-hint.css";

export function ChapterPlaybackHint({
  footer,
  kind,
  save,
}: {
  footer: RefObject<HTMLDivElement | null>;
  kind: "settings" | "track";
  save: (change: BookAudioChange) => void;
}) {
  const { t } = useLingui();
  const track = kind === "track";
  const title = track ? t`查看片段轨道` : t`选择朗读方式`;
  const description = track
    ? t`展开这里可以看到每段的生成进度，点已生成的片段可定位到正文。`
    : t`整本书可共用旁白音色和语音模型，也可以切换为多角色朗读。`;
  const buttonText = t`知道了`;
  const closeLabel = t`关闭`;

  useEffect(() => {
    const action = track ? "toggle-clip-track" : "book-audio-settings";
    const container = footer.current;
    if (!container) return;
    const target = container.querySelector<HTMLButtonElement>(
      `[data-action="${action}"]`,
    );
    if (!target) return;
    const acknowledge = () =>
      save({ kind: track ? "dismiss_track_guide" : "dismiss_guide" });
    const instance = hints({
      beacon: {
        side: "top",
        align: track ? "start" : "end",
        animate: false,
        className: "chapter-feature-beacon",
      },
      popoverClass: "chapter-feature-popover",
      buttonText,
      hints: [
        {
          id: kind,
          element: track ? target : (target.querySelector("svg") ?? target),
          popover: {
            title,
            description,
            side: "top",
            align: "end",
            onPopoverRender: ({ closeButton }) =>
              closeButton.setAttribute("aria-label", closeLabel),
          },
        },
      ],
      onDismiss: () => {
        acknowledge();
        target.focus({ preventScroll: true });
      },
    });
    instance.show();
    // Playback notices and compact transport rows can move the target without a window resize.
    const resize = new ResizeObserver(() => instance.refresh());
    resize.observe(container);
    const bar = target.closest('[data-slot="chapter-playback-bar"]');
    if (bar) resize.observe(bar);
    // Opening settings already acknowledges its hint in the book settings workflow.
    if (track) target.addEventListener("click", acknowledge);
    return () => {
      target.removeEventListener("click", acknowledge);
      resize.disconnect();
      instance.hide();
    };
  }, [footer, kind, track, save, title, description, buttonText, closeLabel]);
  return null;
}

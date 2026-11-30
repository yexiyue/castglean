import { useLingui } from "@lingui/react/macro";
import { hints } from "driver.js/hints";
import { useEffect, type RefObject } from "react";
import type { BookAudioChange } from "@/lib/bindings";
import "driver.js/dist/hints.css";
import "./chapter-playback-hint.css";

export function ChapterPlaybackHint({
  footer,
  save,
}: {
  footer: RefObject<HTMLDivElement | null>;
  save: (change: BookAudioChange) => void;
}) {
  const { t } = useLingui();
  const title = t`选择朗读方式`;
  const description = t`整本书可共用旁白音色和语音模型，也可以切换为多角色朗读。`;
  const buttonText = t`知道了`;
  const closeLabel = t`关闭`;

  useEffect(() => {
    const container = footer.current;
    if (!container) return;
    const target = container.querySelector<HTMLButtonElement>(
      '[data-action="book-audio-settings"]',
    );
    if (!target) return;
    const instance = hints({
      beacon: {
        side: "top",
        align: "end",
        animate: false,
        className: "chapter-feature-beacon",
      },
      popoverClass: "chapter-feature-popover",
      buttonText,
      hints: [
        {
          id: "settings",
          element: target.querySelector("svg") ?? target,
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
        save({ kind: "dismiss_guide" });
        target.focus({ preventScroll: true });
      },
    });
    instance.show();
    // Playback notices and compact transport rows can move the target without a window resize.
    const resize = new ResizeObserver(() => instance.refresh());
    resize.observe(container);
    const bar = target.closest('[data-slot="chapter-playback-bar"]');
    if (bar) resize.observe(bar);
    // Sibling actions can move the headphones without resizing the playback bar.
    const actions = new MutationObserver(() => instance.refresh());
    if (target.parentElement)
      actions.observe(target.parentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    return () => {
      actions.disconnect();
      resize.disconnect();
      instance.hide();
    };
  }, [footer, save, title, description, buttonText, closeLabel]);
  return null;
}

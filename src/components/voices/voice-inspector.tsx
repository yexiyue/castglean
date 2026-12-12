import { type ReactNode, useEffect } from "react";
import { cn } from "@/lib/utils";

const nestedOverlaySelector =
  '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="combobox-content"], [data-slot="select-content"]';

/**
 * 音色中心的主从分栏壳：未选中音色时列表占满全宽；选中后在宽窗（>=1024px）
 * 与右侧非模态检查器并排显示，在窄窗下检查器贴右滑出且不锁死底部播放器。
 */
export function VoiceInspectorSplit({
  inspector,
  children,
}: {
  inspector?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {inspector}
    </div>
  );
}

export function VoiceInspector({
  title,
  onClose,
  children,
  className,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(nestedOverlaySelector)
      ) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <section
      aria-label={title}
      data-slot="voice-inspector"
      tabIndex={-1}
      className={cn(
        "absolute inset-y-0 right-0 z-20 flex w-full max-w-md flex-col overflow-hidden border-l border-border bg-card shadow-lg outline-none lg:static lg:z-auto lg:w-[26rem] lg:max-w-none lg:shrink-0 lg:shadow-none xl:w-[28rem]",
        className,
      )}
    >
      {children}
    </section>
  );
}

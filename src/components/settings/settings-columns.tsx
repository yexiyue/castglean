import { useLingui } from "@lingui/react/macro";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { PanelResizeHandle } from "@/components/panel-resize-handle";

const minSidebarWidth = 160;
const maxSidebarWidth = 360;
const minContentWidth = 360;
const splitterWidth = 4;

export function SettingsColumns({
  active,
  navigation,
  children,
}: {
  active: boolean;
  navigation: ReactNode;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const sidebarId = useId();
  const layout = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [preferredWidth, setPreferredWidth] = useState<number>();

  useLayoutEffect(() => {
    const element = layout.current;
    if (!active || !element) return;
    const measure = () => {
      const width = element.clientWidth;
      if (
        width <= minSidebarWidth + minContentWidth + splitterWidth &&
        document.activeElement?.getAttribute("aria-controls") === sidebarId
      ) {
        const sidebar = element.querySelector(
          "[data-slot=settings-navigation]",
        );
        const target =
          sidebar?.querySelector<HTMLElement>('[aria-current="page"]') ??
          sidebar?.querySelector<HTMLInputElement>('input[type="search"]');
        target?.focus({ preventScroll: true });
      }
      setLayoutWidth(width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, sidebarId]);

  const defaultWidth = layoutWidth > 0 && layoutWidth < 600 ? 176 : 224;
  const widthLimit = layoutWidth
    ? Math.max(
        minSidebarWidth,
        Math.min(
          maxSidebarWidth,
          layoutWidth - minContentWidth - splitterWidth,
        ),
      )
    : maxSidebarWidth;
  const sidebarWidth = Math.min(preferredWidth ?? defaultWidth, widthLimit);

  return (
    <div
      ref={layout}
      className="flex size-full min-h-0 min-w-0 overflow-hidden bg-card"
      data-slot="settings-layout"
    >
      <aside
        id={sidebarId}
        className="flex shrink-0 flex-col bg-sidebar text-sidebar-foreground"
        data-slot="settings-navigation"
        style={{ width: sidebarWidth }}
      >
        {navigation}
      </aside>
      <PanelResizeHandle
        label={t({
          comment: "设置分类与正文间的分隔柄，用于调整左侧宽度",
          message: "调整设置侧栏宽度",
        })}
        controls={sidebarId}
        value={sidebarWidth}
        min={minSidebarWidth}
        max={widthLimit}
        onChange={(width) => {
          if (width !== sidebarWidth) setPreferredWidth(width);
        }}
        hidden={widthLimit === minSidebarWidth}
        className="relative bg-sidebar select-none before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-sidebar-border after:absolute after:-inset-x-1.5 after:inset-y-0 hover:before:bg-sidebar-ring focus-visible:outline-sidebar-ring"
      />
      {children}
    </div>
  );
}

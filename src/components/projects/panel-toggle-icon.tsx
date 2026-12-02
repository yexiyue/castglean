import { motion } from "motion/react";
import { useMediaQuery } from "@/hooks/use-media-query";

// Frame and chevron adapted from IconMCP's collapse-left-panel icon.
const collapseLeft = "M10.75 5.75 L8.5 8 L10.75 10.25";
const expandLeft = "M8.5 5.75 L10.75 8 L8.5 10.25";
const reverseSide = "translate(16 0) scale(-1 1)";

export function PanelToggleIcon({
  side,
  expanded,
}: {
  side: "left" | "right";
  expanded: boolean;
}) {
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const chevron = expanded ? collapseLeft : expandLeft;

  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <g transform={side === "right" ? reverseSide : undefined}>
        <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
        <line x1="6" y1="2.75" x2="6" y2="13.25" />
        {reduceMotion ? (
          <path d={chevron} />
        ) : (
          <motion.path
            initial={false}
            animate={{ d: chevron }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          />
        )}
      </g>
    </svg>
  );
}

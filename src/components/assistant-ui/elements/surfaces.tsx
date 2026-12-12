"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const mono = "font-mono text-[11px] tracking-tight";

export function ShimmerLabel({
  active = true,
  className,
  ...props
}: ComponentProps<"span"> & { active?: boolean }) {
  return (
    <span
      className={cn(
        "inline-block max-w-full truncate align-bottom",
        active &&
          "motion-safe:shimmer [--shimmer-color:var(--foreground)] motion-safe:[clip-path:inset(1px_0)]",
        className,
      )}
      {...props}
    />
  );
}

export const ghostButton =
  "flex items-center justify-center rounded-full text-muted-foreground outline-hidden transition-[background-color,color,scale] duration-150 hover:bg-foreground/[0.06] hover:text-foreground/90 focus-visible:ring-1 focus-visible:ring-foreground/20 motion-safe:active:scale-[0.96] motion-reduce:transition-none dark:hover:bg-foreground/[0.09]";

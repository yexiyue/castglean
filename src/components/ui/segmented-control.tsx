"use client";

import { Radio } from "@animate-ui/react/primitives/base-ui/radio";
import { RadioGroup } from "@animate-ui/react/primitives/base-ui/radio-group";
import { cn } from "cn";
import type * as React from "react";

export interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  id?: string;
  options: readonly SegmentedControlOption<T>[];
  value?: T | "";
  onValueChange: (value: T) => void;
  disabled?: boolean;
  invalid?: boolean;
  emptyLabel?: React.ReactNode;
  size?: "default" | "sm";
  fullWidth?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

export function SegmentedControl<T extends string = string>({
  id,
  options,
  value = "",
  onValueChange,
  disabled = false,
  invalid = false,
  emptyLabel,
  size = "default",
  fullWidth = false,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: SegmentedControlProps<T>) {
  if (options.length === 0) {
    return (
      <div
        id={id}
        role="radiogroup"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-disabled="true"
        aria-invalid={invalid || undefined}
        data-slot="segmented-control"
        data-size={size}
        data-empty="true"
        data-full-width={fullWidth ? "true" : undefined}
        className={cn(
          "inline-flex max-w-full items-center rounded-lg border border-border bg-muted/40 px-2.5 text-muted-foreground select-none",
          size === "sm" ? "min-h-7 text-xs" : "min-h-8 text-sm",
          fullWidth ? "flex w-full" : "w-fit",
          invalid && "border-destructive/50 text-destructive",
          className,
        )}
      >
        <span className="truncate">{emptyLabel ?? "—"}</span>
      </div>
    );
  }

  return (
    <RadioGroup
      id={id}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      aria-invalid={invalid || undefined}
      data-slot="segmented-control"
      data-size={size}
      data-full-width={fullWidth ? "true" : undefined}
      value={value}
      disabled={disabled}
      onValueChange={(next: unknown) => {
        if (typeof next !== "string") return;
        const matched = options.find((option) => option.value === next);
        if (matched) onValueChange(matched.value);
      }}
      className={cn(
        "max-w-full items-center gap-0.5 rounded-lg bg-muted",
        size === "sm" ? "min-h-7 p-0.5" : "min-h-8 p-0.75",
        fullWidth ? "flex w-full flex-wrap" : "inline-flex w-fit flex-wrap",
        invalid && "ring-1 ring-destructive/50",
        disabled && "opacity-60",
        className,
      )}
    >
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          disabled={disabled || option.disabled}
          aria-label={option.ariaLabel}
          nativeButton
          render={<button type="button" />}
          data-slot="segmented-control-item"
          className={cn(
            "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-transparent font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none select-none hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-xs dark:aria-checked:border-input dark:aria-checked:bg-background dark:aria-checked:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0",
            size === "sm"
              ? "min-h-6 px-2.5 py-0.5 text-xs"
              : "min-h-6.5 px-2.5 py-0.5 text-sm",
            fullWidth ? "min-w-fit flex-1" : "shrink-0",
          )}
        >
          {option.icon}
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

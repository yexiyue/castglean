import { cn } from "@/lib/utils";

export function VoiceMark({
  name,
  size = "md",
}: {
  name: string;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center border border-border/60 bg-muted font-medium text-muted-foreground before:content-[attr(data-initial)]",
        size === "sm"
          ? "size-8 rounded-md text-sm"
          : size === "lg"
            ? "size-12 rounded-xl text-xl"
            : "size-9 rounded-lg text-base",
      )}
      data-initial={Array.from(name.trim())[0]?.toLocaleUpperCase()}
    />
  );
}

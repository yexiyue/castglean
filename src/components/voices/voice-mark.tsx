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
        "inline-grid shrink-0 place-items-center rounded-md bg-muted font-medium text-muted-foreground before:content-[attr(data-initial)]",
        size === "sm"
          ? "size-8 text-sm"
          : size === "lg"
            ? "size-12 text-xl"
            : "size-9 text-base",
      )}
      data-initial={Array.from(name.trim())[0]?.toLocaleUpperCase()}
    />
  );
}

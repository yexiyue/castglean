import type { ReactNode } from "react";
import type { AppIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

export function SectionTag({
  icon: Icon,
  children,
}: {
  icon: AppIcon;
  children: ReactNode;
}) {
  return (
    <h3 className="flex items-center gap-1.5 text-sm font-medium">
      <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
      {children}
    </h3>
  );
}

export function Property({
  label,
  secondary = false,
  children,
}: {
  label: ReactNode;
  secondary?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-baseline gap-4">
      <dt className="text-sm wrap-anywhere text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-right text-sm wrap-anywhere",
          secondary ? "text-muted-foreground" : "font-medium",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

export function PropertyGroup({
  title,
  icon: Icon,
  children,
}: {
  title: ReactNode;
  icon: AppIcon;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <SectionTag icon={Icon}>{title}</SectionTag>
      <dl className="flex flex-col gap-2">{children}</dl>
    </section>
  );
}

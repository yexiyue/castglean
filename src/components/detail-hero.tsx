import { useLingui } from "@lingui/react/macro";
import type { ReactNode, Ref } from "react";
import { XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * 详情弹窗与右侧检查器的统一头部：图标居左，右侧按同一垂直基线依次排列
 * 标题与徽章、副标题说明和次要元信息，避免徽章挤压副标题换行或元信息脱轴。
 */
export function DetailHero({
  icon,
  title,
  badge,
  description,
  meta,
  surface = "dialog",
  onClose,
  closeLabel,
  headingRef,
}: {
  icon: ReactNode;
  title: ReactNode;
  badge?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  surface?: "dialog" | "panel";
  onClose?: () => void;
  closeLabel?: string;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const { t } = useLingui();
  const content = (
    <div className="flex min-w-0 items-start gap-3.5">
      <div className="shrink-0 pt-0.5">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {surface === "panel" ? (
            <h2
              ref={headingRef}
              tabIndex={headingRef ? -1 : undefined}
              className="min-w-0 text-base leading-6 font-semibold tracking-tight wrap-break-word outline-none"
            >
              {title}
            </h2>
          ) : (
            <DialogTitle className="min-w-0 text-base leading-6 font-semibold tracking-tight wrap-break-word">
              {title}
            </DialogTitle>
          )}
          {badge}
        </div>
        {description &&
          (surface === "panel" ? (
            <p className="mt-0.5 text-sm leading-5 wrap-break-word text-muted-foreground">
              {description}
            </p>
          ) : (
            <DialogDescription className="mt-0.5 text-sm leading-5 wrap-break-word">
              {description}
            </DialogDescription>
          ))}
        {meta && (
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground tabular-nums">
            {meta}
          </div>
        )}
      </div>
    </div>
  );

  if (surface === "panel") {
    return (
      <header
        data-slot="detail-hero-panel"
        className="relative flex shrink-0 flex-col gap-0 border-b border-border bg-muted/50 px-5 py-4 pr-12"
      >
        {content}
        {onClose && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-3.5 right-3.5"
            aria-label={closeLabel ?? t`关闭`}
            onClick={onClose}
          >
            <XIcon />
          </Button>
        )}
      </header>
    );
  }

  return (
    <DialogHeader className="gap-0 rounded-t-xl bg-muted/50">
      {content}
    </DialogHeader>
  );
}

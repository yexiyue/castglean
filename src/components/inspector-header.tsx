import { useLingui } from "@lingui/react/macro";
import type { ReactNode, Ref } from "react";
import { XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

export function InspectorHeader({
  title,
  titleContent,
  actions,
  headingRef,
  onClose,
}: {
  title: string;
  titleContent?: ReactNode;
  actions?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <header className="flex shrink-0 items-start justify-between gap-3 border-b py-2 pr-2.5 pl-5">
      {titleContent ? (
        <div className="min-w-0 flex-1">{titleContent}</div>
      ) : (
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="my-0.5 max-h-[30dvh] min-w-0 overflow-y-auto text-dialog-title leading-6 font-semibold wrap-anywhere outline-none"
        >
          {title}
        </h2>
      )}
      <div className="flex shrink-0 items-center gap-1">
        {actions}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t`关闭`}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
    </header>
  );
}

import { useId } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { FileUploadIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 导入页的拖放区：说明「拖放或点击选择」并承载选择按钮。
 * 系统文件拖放由 Tauri 原生事件在整窗接收（见 useDragImport），这里只负责外观与入口，
 * 不是命中区域。
 */
export function ImportDropzone({
  compact,
  disabled,
  onChoose,
}: {
  /** 已有待确认文件或已绑定工程时收为一行。 */
  compact: boolean;
  disabled?: boolean;
  onChoose: () => void;
}) {
  const { t } = useLingui();
  const hintId = useId();
  if (compact)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border px-4 py-2.5">
        <FileUploadIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          <Trans>拖放或选择更多 TXT 文件</Trans>
        </span>
        <Button variant="outline" disabled={disabled} onClick={onChoose}>
          <Trans>选择 TXT 文件</Trans>
        </Button>
      </div>
    );
  return (
    <button
      type="button"
      aria-label={t`选择 TXT 文件`}
      aria-describedby={hintId}
      disabled={disabled}
      onClick={onChoose}
      className="flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-muted/40 px-6 py-10 text-center transition-colors outline-none hover:border-ring/50 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className="mb-2 flex size-10 items-center justify-center rounded-md bg-muted text-muted-foreground"
      >
        <FileUploadIcon className="size-5" />
      </span>
      <span className="text-sm font-medium">
        <Trans comment="导入页拖放区主提示">拖放 TXT 到此处</Trans>
      </span>
      <span id={hintId} className="text-sm text-muted-foreground">
        <Trans comment="导入页拖放区格式说明">
          仅支持 .txt，可一次添加多个文件。
        </Trans>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          buttonVariants({ variant: "outline" }),
          "pointer-events-none mt-3",
        )}
      >
        <Trans>选择 TXT 文件</Trans>
      </span>
    </button>
  );
}

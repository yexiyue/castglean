import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { FileUploadIcon } from "@/components/icons";
import { buttonVariants, PlainButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 导入页空态拖放区：说明「拖放或点击选择」并承载选择入口。
 * 系统文件拖放由 Tauri 原生事件在整窗接收（见 useDragImport），这里只负责外观与点击入口。
 */
export function ImportDropzone({
  disabled,
  onChoose,
}: {
  disabled?: boolean;
  onChoose: () => void;
}) {
  const { t } = useLingui();
  const hintId = useId();
  return (
    <PlainButton
      type="button"
      data-import-choose=""
      aria-label={t`选择 TXT 文件`}
      aria-describedby={hintId}
      disabled={disabled}
      onClick={onChoose}
      className="group/dropzone flex w-full flex-col items-center justify-center gap-2 px-6 py-10 text-center transition-colors hover:bg-muted/35 focus-visible:bg-muted/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className="mb-1.5 flex size-11 items-center justify-center rounded-lg border border-border bg-muted/40 text-muted-foreground transition-colors group-hover/dropzone:border-foreground/20 group-hover/dropzone:text-foreground"
      >
        <FileUploadIcon className="size-5" />
      </span>
      <span className="text-base font-semibold tracking-tight text-foreground">
        <Trans comment="导入页拖放区主提示">拖放 TXT 到此处</Trans>
      </span>
      <span id={hintId} className="text-sm text-muted-foreground">
        <Trans comment="导入页拖放区格式说明">
          支持同时选择多个文件，导入前可确认书名与编码
        </Trans>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          buttonVariants({ size: "default" }),
          "pointer-events-none mt-3 px-4",
        )}
      >
        <Trans>选择 TXT 文件</Trans>
      </span>
    </PlainButton>
  );
}

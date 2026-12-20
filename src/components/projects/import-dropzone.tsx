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
      className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-ring/50 px-6 py-10 text-center transition-colors hover:border-ring hover:bg-muted/40"
    >
      <FileUploadIcon aria-hidden="true" className="mb-1 size-7 text-muted-foreground" />
      <span className="text-base font-semibold">
        <Trans comment="导入页拖放区主提示">拖放 TXT 到此处</Trans>
      </span>
      <span id={hintId} className="text-sm text-muted-foreground">
        <Trans comment="导入页拖放区格式说明">
          可同时添加多个文件
        </Trans>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          buttonVariants({ size: "lg" }),
          "pointer-events-none mt-2 px-4",
        )}
      >
        <Trans>选择 TXT 文件</Trans>
      </span>
    </PlainButton>
  );
}

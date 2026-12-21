import { Trans, useLingui } from "@lingui/react/macro";
import {
  CopyIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  PencilIcon,
  SlidersHorizontalIcon,
  TrashIcon,
  UploadIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** 音色项操作菜单：供卡片、表格行与右侧检查器顶栏共用。 */
export function VoiceItemMenu({
  voiceName,
  open,
  onOpenChange,
  busy = false,
  exportBusy = false,
  subtle = false,
  onRename,
  onExport,
  onDelete,
}: {
  voiceName: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  busy?: boolean;
  exportBusy?: boolean;
  /** 列表卡片/行中默认半隐，悬停、聚焦或打开时显露。 */
  subtle?: boolean;
  onRename: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            data-slot="voice-item-menu-trigger"
            aria-label={t`音色「${voiceName}」的更多操作`}
            className={cn(
              subtle &&
                "text-muted-foreground opacity-70 transition-opacity group-hover/voice-row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100",
            )}
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="data-[slot=dropdown-menu-content]:min-w-40"
        onClick={(event) => event.stopPropagation()}
      >
        <DropdownMenuItem disabled={busy} onClick={onRename}>
          <PencilIcon aria-hidden="true" />
          <Trans comment="重命名库内音色">重命名</Trans>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={busy || exportBusy} onClick={onExport}>
          <UploadIcon aria-hidden="true" />
          <Trans comment="将单个音色导出为音色包">导出音色包</Trans>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={busy}
          onClick={onDelete}
        >
          <TrashIcon aria-hidden="true" />
          <Trans comment="永久删除库内音色">删除音色</Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 预置音色操作菜单：供卡片、表格行与右侧检查器顶栏共用。 */
export function PresetVoiceItemMenu({
  voiceName,
  open,
  onOpenChange,
  subtle = false,
  onOpen,
  onCopyId,
  onOpenModel,
}: {
  voiceName: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 列表卡片/行中默认半隐，悬停、聚焦或打开时显露。 */
  subtle?: boolean;
  /** 打开右侧试听配置；已在检查器顶栏时可省略。 */
  onOpen?: () => void;
  onCopyId: () => void;
  onOpenModel: () => void;
}) {
  const { t } = useLingui();
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            data-slot="voice-item-menu-trigger"
            aria-label={t`音色「${voiceName}」的更多操作`}
            className={cn(
              subtle &&
                "text-muted-foreground opacity-70 transition-opacity group-hover/voice-row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100",
            )}
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="data-[slot=dropdown-menu-content]:min-w-40"
        onClick={(event) => event.stopPropagation()}
      >
        {onOpen && (
          <DropdownMenuItem onClick={onOpen}>
            <SlidersHorizontalIcon aria-hidden="true" />
            <Trans comment="打开预置音色的试听配置面板">试听配置</Trans>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={onCopyId}>
          <CopyIcon aria-hidden="true" />
          <Trans comment="复制预置音色的稳定标识">复制音色 ID</Trans>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onOpenModel}>
          <ExternalLinkIcon aria-hidden="true" />
          <Trans comment="跳转到模型中心查看该预置音色所属模型">
            查看所属模型
          </Trans>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

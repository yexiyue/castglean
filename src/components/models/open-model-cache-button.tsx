import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { FolderOpenIcon, RotateCcwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { commands } from "@/lib/bindings";

export function OpenModelCacheButton({
  variant = "outline",
}: {
  /** 设置页密度较高时用 ghost 降低次要动作的视觉权重；模型中心保持 outline。 */
  variant?: React.ComponentProps<typeof Button>["variant"];
}) {
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function open() {
    setBusy(true);
    try {
      await commands.openModelCache();
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant={variant}
        size="sm"
        disabled={!isTauri() || busy}
        title={failed ? t`无法打开缓存目录，请检查目录权限后重试。` : undefined}
        onClick={() => void open()}
      >
        {failed ? (
          <RotateCcwIcon data-icon="inline-start" />
        ) : (
          <FolderOpenIcon data-icon="inline-start" />
        )}
        <span className="inline-grid">
          <span
            className={
              failed
                ? "invisible col-start-1 row-start-1"
                : "col-start-1 row-start-1"
            }
          >
            <Trans comment="在 Finder 或文件资源管理器中打开宿主当前生效的模型缓存文件夹">
              打开缓存目录
            </Trans>
          </span>
          <span
            className={
              failed
                ? "col-start-1 row-start-1"
                : "invisible col-start-1 row-start-1"
            }
          >
            <Trans>重试打开目录</Trans>
          </span>
        </span>
      </Button>
      {failed && (
        <span role="status" className="sr-only">
          <Trans>无法打开缓存目录，请检查目录权限后重试。</Trans>
        </span>
      )}
    </div>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { ComponentCacheSettings } from "@/components/models/component-cache";
import { OpenModelCacheButton } from "@/components/models/open-model-cache-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldTitle,
} from "@/components/ui/field";
import { errorMessage } from "@/hooks/use-engine-settings";
import {
  commands,
  type EngineSettingsView,
  type StorageLocations,
} from "@/lib/bindings";

type CacheFeedback =
  | "idle"
  | "saving"
  | { kind: "cleared"; items: number }
  | { error: string };

const storageRows =
  "gap-y-0 divide-y divide-border/60 *:py-3 *:first:pt-0 *:last:pb-0";

type Directory = "cache_dir" | "data_dir" | "app_cache_dir";

export function EngineStorageSettings({
  settings,
  current,
  locations,
  disabled,
  onChange,
}: {
  settings: EngineSettingsView | null;
  current: EngineSettingsView | null;
  locations: StorageLocations | null;
  disabled: boolean;
  onChange: (key: Directory, value: string | null) => void;
}) {
  const { t } = useLingui();
  const [cacheFeedback, setCacheFeedback] = useState<CacheFeedback>("idle");
  const [pickerError, setPickerError] = useState<string | null>(null);
  const restartPending =
    !!settings &&
    !!locations &&
    ((settings.data_dir ?? locations.default_data) !== locations.active_data ||
      (settings.app_cache_dir ?? locations.default_cache) !==
        locations.active_cache);

  async function pickDir(key: Directory) {
    setPickerError(null);
    try {
      const picked = await open({ directory: true, multiple: false });
      if (typeof picked === "string") onChange(key, picked);
    } catch (cause) {
      setPickerError(errorMessage(cause));
    }
  }

  const rows: {
    key: Directory;
    title: string;
    active?: string;
    fallback: string;
    chooseLabel: string;
    resetLabel: string;
  }[] = [
    {
      key: "cache_dir",
      title: t`模型缓存目录`,
      fallback: t`共享 Hugging Face 缓存（~/.cache/huggingface/hub）`,
      chooseLabel: t`选择模型缓存目录`,
      resetLabel: t`恢复默认模型缓存目录`,
    },
  ];
  if (locations)
    rows.push(
      {
        key: "data_dir",
        title: t`应用数据目录`,
        active: locations.active_data,
        fallback: locations.default_data,
        chooseLabel: t`选择应用数据目录`,
        resetLabel: t`恢复默认应用数据目录`,
      },
      {
        key: "app_cache_dir",
        title: t`应用缓存目录`,
        active: locations.active_cache,
        fallback: locations.default_cache,
        chooseLabel: t`选择应用缓存目录`,
        resetLabel: t`恢复默认应用缓存目录`,
      },
    );

  return (
    <>
      {pickerError && (
        <FieldDescription role="alert">{pickerError}</FieldDescription>
      )}
      <FieldGroup className={storageRows}>
        {rows.map(
          ({ key, title, active, fallback, chooseLabel, resetLabel }) => {
            const selected = current?.[key] ?? fallback;
            return (
              <Field key={key} orientation="responsive">
                <FieldContent className="min-w-0">
                  <FieldTitle>{title}</FieldTitle>
                  <FieldDescription className="wrap-anywhere">
                    {selected}
                  </FieldDescription>
                  {active && selected !== active && (
                    <FieldDescription className="wrap-anywhere">
                      <Trans>当前使用：{active}</Trans>
                    </FieldDescription>
                  )}
                </FieldContent>
                <div className="flex flex-wrap gap-2">
                  {key === "cache_dir" && (
                    <OpenModelCacheButton variant="ghost" />
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={chooseLabel}
                    disabled={!settings || disabled}
                    onClick={() => void pickDir(key)}
                  >
                    <Trans>选择目录</Trans>
                  </Button>
                  {current?.[key] && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={resetLabel}
                      disabled={disabled}
                      onClick={() => onChange(key, null)}
                    >
                      <Trans>恢复默认</Trans>
                    </Button>
                  )}
                </div>
              </Field>
            );
          },
        )}
        <Field orientation="responsive">
          <FieldContent>
            <FieldTitle>
              <Trans>应用缓存清理</Trans>
            </FieldTitle>
            <FieldDescription>
              <Trans>
                清理旧试听文件、设备校准数据和反馈图片缓存。清理后，你发送的图片只显示文件名。模型、音色与当前试听不受影响。
              </Trans>
            </FieldDescription>
            {typeof cacheFeedback === "object" && "kind" in cacheFeedback && (
              <FieldDescription role="status">
                {/* 清理回执展示真实回收条目数；0 项也是诚实结果 */}
                {cacheFeedback.items > 0
                  ? t`已清理 ${cacheFeedback.items} 项缓存。`
                  : t`没有需要清理的缓存。`}
              </FieldDescription>
            )}
            {typeof cacheFeedback === "object" && "error" in cacheFeedback && (
              <FieldDescription role="alert">
                {cacheFeedback.error}
              </FieldDescription>
            )}
          </FieldContent>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || !settings || cacheFeedback === "saving"}
            onClick={() => {
              setCacheFeedback("saving");
              void commands.clearApplicationCache().then(
                (items) => setCacheFeedback({ kind: "cleared", items }),
                (cause) => setCacheFeedback({ error: errorMessage(cause) }),
              );
            }}
          >
            {cacheFeedback === "saving" ? (
              <Trans comment="正在清理应用缓存">清理中…</Trans>
            ) : (
              <Trans>清理应用缓存</Trans>
            )}
          </Button>
        </Field>
        <ComponentCacheSettings disabled={disabled} />
      </FieldGroup>
      {restartPending && (
        <Alert>
          <AlertTitle>
            <Trans>重启后切换存储目录</Trans>
          </AlertTitle>
          <AlertDescription>
            <Trans>当前仍使用原目录。重启应用后使用已保存的目录。</Trans>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

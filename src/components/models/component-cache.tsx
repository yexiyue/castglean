import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldTitle,
} from "@/components/ui/field";
import {
  type Accelerator,
  type ComponentCache,
  commands,
} from "@/lib/bindings";
import { formatBytes } from "@/lib/models";

export const componentNames = { cuda: "CUDA", cudnn: "cuDNN", rocm: "ROCm" };

export function useComponentCache() {
  const [entries, setEntries] = useState<ComponentCache[]>([]);
  const [issue, setIssue] = useState(false);
  const [clearing, setClearing] = useState(false);
  const sequence = useRef(0);
  const read = useCallback(async (clear: Accelerator | null = null) => {
    const id = ++sequence.current;
    setClearing(clear !== null);
    try {
      const next = await commands.componentCache(clear);
      if (id === sequence.current) {
        setEntries(next);
        setIssue(false);
      }
    } catch {
      if (id === sequence.current) setIssue(true);
    } finally {
      if (id === sequence.current) setClearing(false);
    }
  }, []);
  useEffect(() => {
    void read();
  }, [read]);
  return { entries, read, issue, clearing };
}

export function CacheClear({
  kind,
  disabled,
  onClear,
}: {
  kind: Accelerator;
  disabled: boolean;
  onClear: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => setConfirm(false)}
      >
        <Trans>取消</Trans>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={disabled}
        onClick={() => {
          setConfirm(false);
          onClear();
        }}
      >
        <Trans>确认清除 {componentNames[kind]} 下载缓存</Trans>
      </Button>
    </div>
  ) : (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={disabled}
      onClick={() => setConfirm(true)}
    >
      <Trans>清除缓存</Trans>
    </Button>
  );
}

export function ComponentCacheSettings({ disabled }: { disabled: boolean }) {
  const { t } = useLingui();
  const cache = useComponentCache();
  return (
    <>
      {cache.entries.map(({ kind, bytes }) => (
        <Field key={kind} orientation="responsive" data-slot="component-cache">
          <FieldContent>
            <FieldTitle>
              {componentNames[kind]} · {formatBytes(bytes)}
            </FieldTitle>
            <FieldDescription>
              <Trans>
                下载缓存保留 7 天。清除后需要重新下载，不影响已安装组件。
              </Trans>
            </FieldDescription>
          </FieldContent>
          <CacheClear
            kind={kind}
            disabled={disabled || cache.clearing}
            onClear={() => void cache.read(kind)}
          />
        </Field>
      ))}
      {cache.issue && (
        <div role="alert" className="text-xs text-destructive">
          {t`无法操作下载缓存，请等待组件任务结束后重试。`}{" "}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void cache.read()}
          >
            <Trans>重新读取</Trans>
          </Button>
        </div>
      )}
    </>
  );
}

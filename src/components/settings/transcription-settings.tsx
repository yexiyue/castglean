import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ModelSelect } from "@/components/models/model-select";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { commands, type TranscriptionPreference } from "@/lib/bindings";

export function TranscriptionSettings({
  qwen,
  senseVoice,
}: {
  qwen: string;
  senseVoice: string;
}) {
  const { t } = useLingui();
  const id = useId();
  const [preference, setPreference] = useState<TranscriptionPreference | null>(
    null,
  );
  const revision = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"read" | "save" | null>(null);
  const label = t`语音转写模型`;
  const options = [
    { value: "qwen", label: qwen, detail: t`准确性优先` },
    { value: "sense_voice", label: senseVoice, detail: t`轻量快速` },
  ] as const;

  const read = useCallback(async () => {
    const token = ++revision.current;
    setError(null);
    try {
      const value = await commands.transcriptionPreference(null);
      if (token === revision.current) setPreference(value);
    } catch {
      if (token === revision.current) setError("read");
    }
  }, []);

  useEffect(() => {
    void read();
    return () => {
      revision.current++;
    };
  }, [read]);

  async function save(next: TranscriptionPreference) {
    if (!preference || next === preference || saving) return;
    setSaving(true);
    setError(null);
    try {
      setPreference(await commands.transcriptionPreference(next));
    } catch {
      setError("save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Separator />
      <Field className="gap-2" data-invalid={!!error || undefined}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldLabel htmlFor={id} className="text-sm font-medium">
            {label}
          </FieldLabel>
          <ModelSelect
            id={id}
            aria-label={label}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${id}-desc ${id}-error` : `${id}-desc`}
            options={options}
            value={preference}
            placeholder={t`尚未读取`}
            disabled={!preference || saving}
            onChange={(value) => void save(value)}
          />
        </div>
        <FieldDescription id={`${id}-desc`} className="text-xs leading-5">
          <Trans>用于导入音频和听声克隆。切换模型不会改动已有逐字稿。</Trans>
        </FieldDescription>
        {error && (
          <div
            id={`${id}-error`}
            role="alert"
            className="flex flex-wrap items-center gap-2 text-xs text-destructive"
          >
            {error === "read" ? (
              <>
                <Trans>语音转写模型偏好读取失败。</Trans>
                <Button size="sm" variant="outline" onClick={() => void read()}>
                  <Trans>重试读取</Trans>
                </Button>
              </>
            ) : (
              <Trans>语音转写模型偏好保存失败，请重试。</Trans>
            )}
          </div>
        )}
      </Field>
    </>
  );
}

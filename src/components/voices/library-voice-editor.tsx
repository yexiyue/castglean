import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { commands } from "@/lib/bindings";

const voiceNameSchema = z.object({
  name: z.string().refine((value) => !!value.trim()),
});
const voiceDescriptionSchema = z.object({ description: z.string() });

/** 顶栏就地重命名表单：回车保存，Escape 取消。 */
export function InlineVoiceNameEditor({
  name,
  savedName,
  busy = false,
  onNameChange,
  onSave,
  onCancel,
}: {
  name: string;
  savedName: string;
  busy?: boolean;
  onNameChange: (name: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const inputRef = useRef<HTMLInputElement>(null);
  const dirty = name.trim() !== savedName;
  const valid = voiceNameSchema.safeParse({ name }).success;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !valid) return;
        if (!dirty) {
          onCancel();
          return;
        }
        onSave();
      }}
    >
      <div className="flex items-center gap-1.5">
        <Input
          ref={inputRef}
          value={name}
          disabled={busy}
          aria-label={t`音色名称`}
          aria-invalid={!valid}
          className="h-7 text-sm font-medium"
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
        />
        <Button
          type="submit"
          size="sm"
          className="h-7 shrink-0 px-2.5"
          disabled={busy || !valid || !dirty}
        >
          <Trans comment="保存就地编辑的音色名称">保存</Trans>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 shrink-0 px-2"
          disabled={busy}
          onClick={onCancel}
        >
          <Trans>取消</Trans>
        </Button>
      </div>
      {!valid && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>请输入音色名称。</Trans>
        </p>
      )}
    </form>
  );
}

/// 描述编辑：直接调用宿主 describe 命令，身份与引用关系保持不变。
export function LibraryVoiceDescriptionEditor({
  voiceId,
  saved,
  busy = false,
  draft,
  onDraftChange,
  onSaved,
  perform,
  onUnknown,
}: {
  voiceId: string;
  saved: string | null;
  busy?: boolean;
  draft?: string;
  onDraftChange?: (value: string | null, expected?: string) => void;
  onSaved?: () => void | Promise<void>;
  perform?: (action: () => Promise<void>) => Promise<void>;
  onUnknown?: (
    draft: string,
    value: string | null,
    operationId: string,
    phase: "write" | "read",
  ) => void;
}) {
  const { t } = useLingui();
  const formId = useId();
  const form = useForm({
    resolver: zodResolver(voiceDescriptionSchema),
    defaultValues: { description: saved ?? "" },
  });
  const lastSnapshot = useRef(saved);
  const saving = useRef(false);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const dirty = form.formState.isDirty;
  const { reset } = form;
  const initialDraft = useRef(draft);
  useEffect(() => {
    if (initialDraft.current !== undefined)
      form.setValue("description", initialDraft.current, { shouldDirty: true });
  }, [form.setValue]);
  useEffect(() => {
    if (lastSnapshot.current === saved) return;
    lastSnapshot.current = saved;
    if (
      state !== "saving" &&
      (!dirty || form.getValues("description").trim() === (saved ?? ""))
    )
      reset({ description: saved ?? "" });
  }, [dirty, form.getValues, reset, saved, state]);
  return (
    <form
      className="space-y-2"
      onSubmit={form.handleSubmit(async ({ description }) => {
        if (busy || !dirty || saving.current) return;
        saving.current = true;
        setState("saving");
        const submitted = description.trim();
        const operationId = crypto.randomUUID();
        let confirmed = false;
        try {
          const write = async () => {
            await commands.describeLibraryVoice(
              voiceId,
              submitted || null,
              operationId,
            );
          };
          if (perform) await perform(write);
          else await write();
          confirmed = true;
          onDraftChange?.(null, description);
          reset({ description: submitted });
          setState("saved");
          await onSaved?.();
        } catch {
          if (onUnknown) {
            onUnknown(
              description,
              submitted || null,
              operationId,
              confirmed ? "read" : "write",
            );
            setState("idle");
          } else setState("error");
        } finally {
          saving.current = false;
        }
      })}
    >
      <Field>
        <Textarea
          {...form.register("description", {
            onChange: (event) => {
              setState("idle");
              const value = event.target.value;
              onDraftChange?.(
                value === form.formState.defaultValues?.description
                  ? null
                  : value,
              );
            },
          })}
          id={formId}
          aria-label={t`声音描述`}
          placeholder={t`添加声音特征描述，便于配音匹配…`}
          className="min-h-20 resize-y"
          disabled={busy || state === "saving"}
        />
      </Field>
      {(dirty || state === "saving" || state === "error") && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={busy || !dirty || state === "saving"}
          >
            {state === "saving" ? (
              <Trans>正在更新…</Trans>
            ) : state === "error" ? (
              <Trans>重试更新</Trans>
            ) : (
              <Trans comment="更新库内音色的声音描述">更新</Trans>
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || state === "saving"}
            onClick={() => {
              reset();
              onDraftChange?.(null);
              setState("idle");
            }}
          >
            <Trans>取消</Trans>
          </Button>
        </div>
      )}
      {state === "saved" && !dirty ? (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>描述已更新。</Trans>
        </p>
      ) : null}
      {state === "error" ? (
        <p role="alert" className="text-xs text-destructive">
          <Trans>描述未保存，请检查存储位置后重试。</Trans>
        </p>
      ) : null}
    </form>
  );
}

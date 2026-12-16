import { Trans, useLingui } from "@lingui/react/macro";
import { type KeyboardEvent, useId } from "react";
import { PencilIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { AuditionText } from "@/components/voices/audition-text";
import { synthesisDeviceLabel } from "@/lib/models";
import type { AuditionChoice } from "./casting-resources";

function moveChoice(event: KeyboardEvent<HTMLUListElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const choices = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      '[role="checkbox"]:not(:disabled):not([aria-disabled="true"])',
    ),
  );
  const current = choices.indexOf(event.target as HTMLElement);
  if (current < 0) return;
  event.preventDefault();
  choices[current + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

export function CastingChoices({
  items,
  disabled,
  checking,
  onSelect,
  onEdit,
}: {
  items: AuditionChoice[];
  disabled: boolean;
  checking: boolean;
  onSelect: (id: string, checked: boolean) => void;
  onEdit: (item: AuditionChoice) => void;
}) {
  const { t } = useLingui();
  const original = items[0].text;
  const sharedText =
    items.every((item) => item.text === original) &&
    items.filter((item) => item.words === original).length > 1
      ? original
      : null;
  return (
    <>
      {sharedText && (
        <div className="border-b pb-2">
          <AuditionText text={sharedText} />
        </div>
      )}
      <ul className="divide-y" onKeyDown={moveChoice}>
        {items.map((item) => {
          const { source, targetName, id, available, checked, words } = item;
          const device = synthesisDeviceLabel(source.device);
          const name =
            source.kind === "directory" ? source.label : source.description;
          const label = (
            <span className="min-w-0 leading-5 wrap-anywhere">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold">{targetName}</span>
                <span className="font-normal">{name}</span>
              </span>
              <span className="block text-xs font-normal text-muted-foreground">
                {item.modelName} · {device}
              </span>
            </span>
          );
          return (
            <li key={id} className="space-y-1.5 py-2">
              <div className="flex min-w-0 items-start gap-1.5">
                {items.length > 1 ? (
                  <FieldLabel className="min-w-0 flex-1 cursor-pointer items-start gap-2 has-data-checked:bg-transparent dark:has-data-checked:bg-transparent">
                    <Checkbox
                      className="mt-0.5"
                      aria-label={targetName}
                      checked={checked}
                      disabled={disabled || !available}
                      onCheckedChange={(value) => onSelect(id, value)}
                    />
                    {label}
                  </FieldLabel>
                ) : (
                  <div className="min-w-0 flex-1">{label}</div>
                )}
                {available && (
                  <Button
                    data-edit-choice={id}
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    aria-label={t`修改${targetName}的试听文本`}
                    title={t`修改${targetName}的试听文本`}
                    disabled={disabled}
                    onClick={() => onEdit(item)}
                  >
                    <PencilIcon aria-hidden />
                  </Button>
                )}
              </div>
              {!checking && !available && (
                <p className="text-xs text-warning-foreground">
                  <Trans>此模型尚未就绪</Trans>
                </p>
              )}
              {words !== sharedText && <AuditionText text={words} />}
              {checked && item.invalid && <AuditionError limit={item.limit} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function AuditionError({ limit }: { limit: number }) {
  return (
    <FieldError>
      <Trans>请输入 1 到 {limit} 个字的试听文本。</Trans>
    </FieldError>
  );
}

export function CastingTextEditor({
  choice,
  value,
  invalid,
  disabled,
  onChange,
}: {
  choice: AuditionChoice | undefined;
  value: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  return (
    <Field className="gap-2 py-2">
      <FieldLabel htmlFor={id}>
        {choice ? t`${choice.targetName}的试听文本` : t`给 AI 的反馈（选填）`}
      </FieldLabel>
      <Textarea
        id={id}
        data-answer-focus=""
        className="max-h-32 min-h-20 overflow-y-auto"
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      <div id={`${id}-hint`}>
        {invalid &&
          (choice ? (
            <AuditionError limit={choice.limit} />
          ) : (
            <FieldError>
              <Trans>请缩短反馈并移除无效字符。</Trans>
            </FieldError>
          ))}
        {choice ? (
          <div className="flex items-center justify-between">
            <Button
              variant="link"
              size="xs"
              className="px-0"
              disabled={disabled || value === choice.text}
              onClick={() => onChange(choice.text)}
            >
              <Trans>恢复原文</Trans>
            </Button>
            <span className="text-xs text-muted-foreground tabular-nums">
              {Array.from(value.trim()).length}/{choice.limit}
            </span>
          </div>
        ) : (
          !invalid && (
            <p className="text-xs text-muted-foreground">
              <Trans>这次不会生成试听。AI 可能根据反馈重新推荐。</Trans>
            </p>
          )
        )}
      </div>
    </Field>
  );
}

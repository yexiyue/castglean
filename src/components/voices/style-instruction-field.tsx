import { Trans, useLingui } from "@lingui/react/macro";
import type { Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { StyleSpec, StyleTagGroup } from "@/lib/bindings";
import {
  exceedsRecommendedLength,
  formatTagGroupSelections,
  normalizeSingleChoiceValue,
  parseTagGroupSelections,
  type StyleValidationError,
  styleFreeTextPlaceholder,
  styleGroupLabel,
  styleOptionLabel,
  toggleTagGroupSelection,
} from "@/lib/style-spec";
import { cn } from "@/lib/utils";

const INLINE_CHIP_LIMIT = 5;

type Props = {
  inputRef?: Ref<HTMLTextAreaElement>;
  id: string;
  spec: StyleSpec | null | undefined;
  value: string;
  onChange: (value: string) => void;
  error: StyleValidationError | null;
  disabled?: boolean;
  layout?: "dialog" | "panel" | "section" | "embedded";
};

function StyleErrorMessage({
  id,
  error,
}: {
  id: string;
  error: StyleValidationError | null;
}) {
  if (!error) return null;
  return (
    <FieldError id={id}>
      {error.code === "max_chars" ? (
        <Trans>风格指令不能超过 {error.max} 字符。</Trans>
      ) : error.code === "forbidden" ? (
        <Trans>风格指令不能包含「{error.token}」。</Trans>
      ) : error.code === "byte_limit" ? (
        <Trans>风格指令不能超过 {error.maxBytes} 字节。</Trans>
      ) : error.code === "tag_conflict" ? (
        <Trans>存在冲突的风格标签，请检查互斥项。</Trans>
      ) : (
        <Trans>当前模型不支持该风格指令。</Trans>
      )}
    </FieldError>
  );
}

function SingleChoiceStyleField({
  id,
  spec,
  value,
  onChange,
  error,
  disabled,
}: Omit<Props, "spec" | "layout"> & {
  spec: Extract<StyleSpec, { kind: "single_choice" }>;
}) {
  const { i18n } = useLingui();
  const selected = normalizeSingleChoiceValue(spec, value);
  return (
    <Field data-invalid={!!error}>
      <FieldTitle id={`${id}-label`}>
        <Trans>风格指令</Trans>
      </FieldTitle>
      <FieldSet
        aria-labelledby={`${id}-label`}
        className="flex-row flex-wrap gap-1.5 text-foreground"
      >
        <Button
          type="button"
          size="xs"
          variant={selected === "" ? "secondary" : "outline"}
          aria-pressed={selected === ""}
          disabled={disabled}
          onClick={() => onChange("")}
        >
          <Trans comment="不指定风格指令的默认选项">默认</Trans>
        </Button>
        {spec.options.map((option) => {
          const active = selected === option.value;
          return (
            <Button
              key={option.value}
              type="button"
              size="xs"
              variant={active ? "secondary" : "outline"}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onChange(active ? "" : option.value)}
            >
              {styleOptionLabel(option, i18n.locale)}
            </Button>
          );
        })}
      </FieldSet>
      <StyleErrorMessage id={`${id}-error`} error={error} />
    </Field>
  );
}

function TagGroupRow({
  id,
  group,
  selected,
  disabled,
  onSelect,
}: {
  id: string;
  group: StyleTagGroup;
  selected: string;
  disabled?: boolean;
  onSelect: (value: string) => void;
}) {
  const { i18n, t } = useLingui();
  const label = styleGroupLabel(group, i18n.locale);
  if (group.options.length > INLINE_CHIP_LIMIT) {
    return (
      <div className="flex items-center gap-2">
        <FieldLabel
          htmlFor={`${id}-${group.id}`}
          className="w-16 shrink-0 text-xs text-muted-foreground"
        >
          {label}
        </FieldLabel>
        <NativeSelect
          id={`${id}-${group.id}`}
          size="sm"
          className="min-w-0 flex-1"
          disabled={disabled}
          value={selected}
          onChange={(event) => onSelect(event.target.value)}
        >
          <option value="">{t`不指定`}</option>
          {group.options.map((option) => (
            <option key={option.value} value={option.value}>
              {styleOptionLabel(option, i18n.locale)}
            </option>
          ))}
        </NativeSelect>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2">
      <span
        id={`${id}-${group.id}-label`}
        className="w-16 shrink-0 pt-1 text-xs text-muted-foreground"
      >
        {label}
      </span>
      <FieldSet
        aria-labelledby={`${id}-${group.id}-label`}
        className="min-w-0 flex-1 flex-row flex-wrap gap-1.5"
      >
        {group.options.map((option) => {
          const active = selected === option.value;
          return (
            <Button
              key={option.value}
              type="button"
              size="xs"
              variant={active ? "secondary" : "outline"}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onSelect(active ? "" : option.value)}
            >
              {styleOptionLabel(option, i18n.locale)}
            </Button>
          );
        })}
      </FieldSet>
    </div>
  );
}

function TagGroupsStyleField({
  id,
  spec,
  value,
  onChange,
  error,
  disabled,
}: Omit<Props, "spec" | "layout"> & {
  spec: Extract<StyleSpec, { kind: "tag_groups" }>;
}) {
  const selections = parseTagGroupSelections(spec, value);
  const hasAny = Object.keys(selections).length > 0;
  function handleSelect(groupId: string, optionValue: string) {
    const next = toggleTagGroupSelection(
      spec,
      selections,
      groupId,
      optionValue,
    );
    onChange(formatTagGroupSelections(spec, next));
  }
  return (
    <Field data-invalid={!!error}>
      <div className="flex items-center justify-between gap-2">
        <FieldTitle id={`${id}-label`}>
          <Trans>风格指令</Trans>
        </FieldTitle>
        {hasAny && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => onChange("")}
          >
            <Trans>清空</Trans>
          </Button>
        )}
      </div>
      <FieldSet aria-labelledby={`${id}-label`} className="gap-2">
        {spec.groups.map((group) => (
          <TagGroupRow
            key={group.id}
            id={id}
            group={group}
            selected={selections[group.id] ?? ""}
            disabled={disabled}
            onSelect={(next) => handleSelect(group.id, next)}
          />
        ))}
      </FieldSet>
      <StyleErrorMessage id={`${id}-error`} error={error} />
    </Field>
  );
}

function FreeTextStyleField({
  inputRef,
  id,
  spec,
  value,
  onChange,
  error,
  disabled,
  layout,
}: Omit<Props, "spec"> & {
  spec: Extract<StyleSpec, { kind: "free_text" }>;
}) {
  const { i18n } = useLingui();
  const count = [...value.trim()].length;
  const recommended = exceedsRecommendedLength(spec, value);
  const presets = spec.presets ?? [];
  const describedBy = [
    `${id}-count`,
    recommended ? `${id}-hint` : null,
    error ? `${id}-error` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Field className="min-w-0" data-invalid={!!error}>
      <div className="flex items-baseline justify-between gap-3">
        <FieldLabel htmlFor={id}>
          <Trans>风格指令</Trans>
        </FieldLabel>
        <span
          id={`${id}-count`}
          className={cn(
            "text-xs tabular-nums",
            count > spec.max_chars
              ? "font-medium text-destructive"
              : "text-muted-foreground",
          )}
        >
          <Trans>
            {count} / {spec.max_chars} 字符
          </Trans>
        </span>
      </div>
      <Textarea
        ref={inputRef}
        id={id}
        value={value}
        placeholder={styleFreeTextPlaceholder(spec, i18n.locale)}
        className={cn(
          "max-h-36 min-w-0 resize-none leading-relaxed text-foreground",
          layout === "embedded" ? "min-h-10" : "min-h-16",
        )}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      {presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-foreground">
          {presets.map((preset) => {
            const active = value.trim() === preset.value;
            return (
              <Button
                key={preset.value}
                type="button"
                size="xs"
                variant={active ? "secondary" : "outline"}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onChange(active ? "" : preset.value)}
              >
                {styleOptionLabel(preset, i18n.locale)}
              </Button>
            );
          })}
        </div>
      )}
      {recommended && !error && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          <Trans>建议控制在 {recommended} 字以内，简短描述更稳定。</Trans>
        </p>
      )}
      <StyleErrorMessage id={`${id}-error`} error={error} />
    </Field>
  );
}

export function StyleInstructionField(props: Props) {
  const { id, spec, value, onChange, error, disabled, layout, inputRef } =
    props;
  if (spec?.kind === "single_choice") {
    return (
      <SingleChoiceStyleField
        id={id}
        spec={spec}
        value={value}
        onChange={onChange}
        error={error}
        disabled={disabled}
      />
    );
  }
  if (spec?.kind === "tag_groups") {
    return (
      <TagGroupsStyleField
        id={id}
        spec={spec}
        value={value}
        onChange={onChange}
        error={error}
        disabled={disabled}
      />
    );
  }
  if (spec?.kind === "free_text") {
    return (
      <FreeTextStyleField
        inputRef={inputRef}
        id={id}
        spec={spec}
        value={value}
        onChange={onChange}
        error={error}
        disabled={disabled}
        layout={layout}
      />
    );
  }
  return (
    <Field className="min-w-0" data-invalid={!!error}>
      <FieldLabel htmlFor={id}>
        <Trans>风格指令</Trans>
      </FieldLabel>
      <Textarea
        ref={inputRef}
        id={id}
        value={value}
        className={cn(
          "max-h-36 min-w-0 resize-none leading-relaxed text-foreground",
          layout === "embedded" ? "min-h-10" : "min-h-16",
        )}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <StyleErrorMessage id={`${id}-error`} error={error} />
    </Field>
  );
}

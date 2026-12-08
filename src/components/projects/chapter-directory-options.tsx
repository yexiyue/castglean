import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useRef, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { FileSplitIcon, ListTreeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  type ChapterGrouping,
  maxChapterGroupSize,
} from "./chapter-directory-groups";

const groupingSchema = z
  .object({ enabled: z.boolean(), size: z.string() })
  .transform(({ enabled, size }, context) => {
    const digits = size.normalize("NFKC").trim();
    const count = /^[0-9]+$/.test(digits) ? Number(digits) : 0;
    const validSize = count >= 1 && count <= maxChapterGroupSize ? count : null;
    if (enabled && validSize === null) {
      context.addIssue({ code: "custom", path: ["size"] });
      return z.NEVER;
    }
    return { enabled, size: validSize };
  });

export function ChapterDirectoryOptions({
  grouping,
  onChange,
  onCheckStructure,
}: {
  grouping: ChapterGrouping;
  onChange: (grouping: ChapterGrouping) => void;
  onCheckStructure?: (returnFocusTo?: HTMLElement) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const openingStructure = useRef(false);
  const [open, setOpen] = useState(false);
  const form = useForm({
    resolver: zodResolver(groupingSchema),
    defaultValues: { enabled: grouping.enabled, size: String(grouping.size) },
  });
  const enabled = useWatch({ control: form.control, name: "enabled" });
  const invalid = enabled && !!form.formState.errors.size;
  const sizeField = form.register("size");
  const title = t({
    comment: "Opens the chapter directory's view options from its toolbar.",
    message: "目录选项",
  });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          form.reset({
            enabled: grouping.enabled,
            size: String(grouping.size),
          });
          openingStructure.current = false;
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={<Button ref={trigger} size="icon-sm" variant="ghost" />}
        aria-label={title}
        title={title}
      >
        <ListTreeIcon />
      </PopoverTrigger>
      <PopoverContent align="end" finalFocus={() => !openingStructure.current}>
        <PopoverTitle id={`${id}-title`}>{title}</PopoverTitle>
        <form
          aria-labelledby={`${id}-title`}
          className="flex flex-col gap-3"
          noValidate
          onSubmit={form.handleSubmit(({ enabled, size }) => {
            onChange({ enabled, size: size ?? grouping.size });
            setOpen(false);
          })}
        >
          <Field orientation="horizontal">
            <Controller
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <Checkbox
                  id={`${id}-enabled`}
                  name={field.name}
                  ref={field.ref}
                  checked={field.value}
                  onBlur={field.onBlur}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            <FieldLabel htmlFor={`${id}-enabled`}>
              <Trans comment="Groups unvolumed audiobook chapters into ranges of their printed chapter numbers.">
                按章号分组
              </Trans>
            </FieldLabel>
          </Field>
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={`${id}-size`}>
              <Trans comment="Size of a chapter-number range. Missing chapters do not reduce the range.">
                每组章数
              </Trans>
            </FieldLabel>
            <Input
              id={`${id}-size`}
              inputMode="numeric"
              autoComplete="off"
              required={enabled}
              disabled={!enabled}
              name={sizeField.name}
              ref={sizeField.ref}
              onChange={sizeField.onChange}
              onBlur={sizeField.onBlur}
              aria-invalid={invalid}
              aria-describedby={invalid ? `${id}-error` : undefined}
            />
            {invalid && (
              <FieldError id={`${id}-error`}>
                <Trans>请输入 1 到 {maxChapterGroupSize} 之间的整数。</Trans>
              </FieldError>
            )}
          </Field>
          <Button type="submit" size="sm" className="self-end">
            <Trans>保存</Trans>
          </Button>
        </form>
        {onCheckStructure && (
          <>
            <Separator />
            <Button
              size="sm"
              variant="ghost"
              className="justify-start"
              onClick={() => {
                openingStructure.current = true;
                setOpen(false);
                onCheckStructure(trigger.current ?? undefined);
              }}
            >
              <FileSplitIcon />
              <Trans>检查分章</Trans>
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

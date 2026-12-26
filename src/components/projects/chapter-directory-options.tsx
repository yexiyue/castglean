import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useRef, useState } from "react";
import { FileSplitIcon, ListTreeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  type ChapterGrouping,
  maxChapterGroupSize,
} from "./chapter-directory-groups";

const GROUP_SIZE_PRESETS = [50, 100, 200] as const;

function parseGroupSize(raw: string): number | null {
  const digits = raw.normalize("NFKC").trim();
  if (!/^[0-9]+$/.test(digits)) return null;
  const count = Number(digits);
  return count >= 1 && count <= maxChapterGroupSize ? count : null;
}

export function ChapterDirectoryOptions({
  grouping,
  onChange,
  onCheckStructure,
  children,
}: {
  children?: React.ReactNode;
  grouping: ChapterGrouping;
  onChange: (grouping: ChapterGrouping) => void;
  onCheckStructure?: (returnFocusTo?: HTMLElement) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const sizeInput = useRef<HTMLInputElement>(null);
  const openingStructure = useRef(false);
  const [open, setOpen] = useState(false);
  const [sizeText, setSizeText] = useState(String(grouping.size));
  const [invalid, setInvalid] = useState(false);
  const title = t({
    comment: "Opens the chapter directory's view options from its toolbar.",
    message: "目录选项",
  });

  function commitSize(closeOnValid: boolean) {
    const parsed = parseGroupSize(sizeText);
    if (parsed === null) {
      setInvalid(true);
      if (closeOnValid) sizeInput.current?.focus();
      return;
    }
    setInvalid(false);
    setSizeText(String(parsed));
    if (parsed !== grouping.size || !grouping.enabled) {
      onChange({ enabled: true, size: parsed });
    }
    if (closeOnValid) setOpen(false);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSizeText(String(grouping.size));
          setInvalid(false);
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
      <PopoverContent
        align="end"
        className="w-56 gap-3 p-3"
        finalFocus={() => !openingStructure.current}
      >
        <PopoverTitle id={`${id}-title`}>{title}</PopoverTitle>
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <FieldLabel
              htmlFor={`${id}-enabled`}
              className="cursor-pointer text-sm leading-none select-none"
            >
              <Trans comment="Groups unvolumed audiobook chapters into ranges of their printed chapter numbers.">
                按章号分组
              </Trans>
            </FieldLabel>
            <Switch
              id={`${id}-enabled`}
              size="sm"
              checked={grouping.enabled}
              onCheckedChange={(checked) => {
                setInvalid(false);
                if (checked) {
                  const nextSize = parseGroupSize(sizeText) ?? grouping.size;
                  setSizeText(String(nextSize));
                  onChange({ enabled: true, size: nextSize });
                } else {
                  onChange({ enabled: false, size: grouping.size });
                }
              }}
            />
          </div>
          {grouping.enabled && (
            <form
              aria-labelledby={`${id}-title`}
              className="flex flex-col gap-2"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                commitSize(true);
              }}
            >
              <Field data-invalid={invalid || undefined}>
                <FieldLabel
                  id={`${id}-size-label`}
                  htmlFor={`${id}-size`}
                  className="text-xs text-muted-foreground"
                >
                  <Trans comment="Size of a chapter-number range. Missing chapters do not reduce the range.">
                    每组章数
                  </Trans>
                </FieldLabel>
                <ToggleGroup
                  aria-labelledby={`${id}-size-label`}
                  value={invalid ? [] : [String(grouping.size)]}
                  className="grid w-full grid-cols-3"
                  spacing={1}
                  size="sm"
                  onValueChange={([value]) => {
                    if (!value) return;
                    setSizeText(value);
                    setInvalid(false);
                    onChange({ enabled: true, size: Number(value) });
                  }}
                >
                  {GROUP_SIZE_PRESETS.map((preset) => (
                    <ToggleGroupItem
                      key={preset}
                      value={String(preset)}
                      className="h-6 text-xs tabular-nums"
                    >
                      {preset}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <Input
                  ref={sizeInput}
                  id={`${id}-size`}
                  className="h-8 tabular-nums"
                  inputMode="numeric"
                  autoComplete="off"
                  value={sizeText}
                  onChange={(event) => {
                    const next = event.target.value;
                    setSizeText(next);
                    if (invalid && parseGroupSize(next) !== null) {
                      setInvalid(false);
                    }
                  }}
                  onBlur={() => commitSize(false)}
                  aria-invalid={invalid}
                  aria-describedby={invalid ? `${id}-error` : undefined}
                />
                {invalid && (
                  <FieldError id={`${id}-error`}>
                    <Trans>
                      请输入 1 到 {maxChapterGroupSize} 之间的整数。
                    </Trans>
                  </FieldError>
                )}
              </Field>
            </form>
          )}
        </div>
        {onCheckStructure && (
          <>
            <Separator />
            <Button
              size="sm"
              variant="ghost"
              className="w-full justify-start"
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
        {children && (
          <>
            <Separator />
            {children}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

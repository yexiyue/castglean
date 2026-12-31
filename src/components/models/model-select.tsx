import { useLingui } from "@lingui/react/macro";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

type ModelOption<T extends string> = {
  value: T;
  label: string;
  detail?: string;
  disabled?: boolean;
};

type Props<T extends string> = {
  value: T | null;
  onChange: (value: T) => void;
  id?: string;
  size?: "sm" | "default";
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  placeholder?: string;
  className?: string;
  options: readonly ModelOption<T>[];
};

export function ModelSelect<T extends string>({
  value,
  onChange,
  id,
  size,
  disabled = false,
  "aria-label": label,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  placeholder,
  className,
  options: items,
}: Props<T>) {
  const { t } = useLingui();
  const selected = items.find((item) => item.value === value);
  return (
    <Select<T>
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        size={size}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        className={cn("w-full max-w-full min-w-0 sm:w-56", className)}
        aria-label={
          label ??
          t({
            comment: "选择音色相关的示例模型，不修改任何工程",
            message: "选择模型",
          })
        }
      >
        {selected?.detail?.trim() ? (
          <SelectValue className="min-w-0">
            <span className="truncate">
              {selected.label}
              <span className="ml-2 text-xs text-muted-foreground">
                {selected.detail}
              </span>
            </span>
          </SelectValue>
        ) : (
          <SelectValue placeholder={placeholder} />
        )}
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              disabled={item.disabled}
            >
              {item.detail?.trim() ? (
                <span className="grid min-w-0 wrap-anywhere whitespace-normal">
                  {item.label}
                  <span className="text-xs text-muted-foreground">
                    {item.detail}
                  </span>
                </span>
              ) : (
                item.label
              )}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

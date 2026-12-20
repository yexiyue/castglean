import { useLingui } from "@lingui/react/macro";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useModelResources } from "@/hooks/use-model-resources";

export function ModelSelect({
  value,
  onChange,
  id,
  allowAll = false,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  allowAll?: boolean;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const { entries } = useModelResources();
  const items = [
    ...(allowAll
      ? [
          {
            value: "all",
            label: t({
              comment: "不限制音色所属模型的筛选项",
              message: "全部模型",
            }),
          },
        ]
      : []),
    ...entries.map((model) => ({
      value: `${model.backend}/${model.model}`,
      label: model.name,
    })),
  ];
  return (
    <Select
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        className="w-full max-w-full min-w-0 sm:w-56"
        aria-label={t({
          comment: "选择音色相关的示例模型，不修改任何工程",
          message: "选择模型",
        })}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

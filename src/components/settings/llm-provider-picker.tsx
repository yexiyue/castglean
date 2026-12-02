import { Radio } from "@animate-ui/react/primitives/base-ui/radio";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { PlusIcon } from "@/components/icons";
import { buttonVariants } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/radio-group";
import { SearchInput } from "@/components/ui/search-input";
import {
  llmProviderPresets,
  type LlmProviderPreset,
} from "./llm-provider-presets";

const groups = [
  {
    id: "api",
    label: msg({ message: "常用供应商", comment: "普通 API 厂商预设分组" }),
  },
  {
    id: "coding",
    label: msg({
      message: "编程套餐",
      comment: "Coding Plan 预设分组，和按量付费 API 区分",
    }),
  },
  { id: "local", label: null },
] as const;

export const customProviderId = "custom";

function ProviderTag({
  value,
  children,
}: {
  value: string;
  children: ReactNode;
}) {
  return (
    <Radio.Root
      value={value}
      nativeButton
      render={<button type="button" />}
      data-slot="provider-tag"
      className={buttonVariants({
        variant: "outline",
        size: "sm",
        className:
          "h-auto min-h-7 max-w-full gap-1.5 py-1 text-left whitespace-normal data-[slot=provider-tag]:border-border aria-checked:data-[slot=provider-tag]:border-foreground aria-checked:data-[slot=provider-tag]:bg-accent",
      })}
    >
      {children}
    </Radio.Root>
  );
}

export function LlmProviderPicker({
  searchId,
  value,
  disabled,
  onSelect,
}: {
  searchId: string;
  value: string;
  disabled: boolean;
  onSelect: (preset: LlmProviderPreset | null, name: string) => void;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/);
  const items = llmProviderPresets.map((preset) => {
    const name = typeof preset.name === "string" ? preset.name : t(preset.name);
    const search = [
      name,
      typeof preset.name === "string" ? preset.name : preset.name.message,
      preset.aliases,
      preset.endpoint,
    ]
      .join(" ")
      .toLowerCase();
    return {
      preset,
      name,
      matches: terms.every((term) => search.includes(term)),
    };
  });

  return (
    <div className="space-y-2.5">
      <SearchInput
        id={searchId}
        className="max-w-md"
        aria-label={t({
          message: "搜索供应商",
          comment: "过滤文本模型供应商预设的搜索框",
        })}
        placeholder={t({
          message: "搜索供应商、域名或套餐…",
          comment: "厂商预设搜索框提示",
        })}
        value={query}
        onValueChange={setQuery}
      />
      {!items.some(({ matches }) => matches) && (
        <p role="status" className="text-sm text-muted-foreground">
          <Trans>没有匹配的供应商。</Trans>
        </p>
      )}
      <RadioGroup
        aria-label={t({
          message: "选择供应商",
          comment: "添加文本模型连接时的供应商预设单选组",
        })}
        className="gap-2.5"
        value={value}
        disabled={disabled}
        onValueChange={(id: string) => {
          if (id === customProviderId) {
            onSelect(null, "");
            return;
          }
          const item = items.find(({ preset }) => preset.id === id);
          if (item) onSelect(item.preset, item.name);
        }}
      >
        {groups.map(({ id, label }) => {
          const visible = items.filter(
            ({ preset, matches }) =>
              preset.group === id && (matches || preset.id === value),
          );
          if (!visible.length && id !== "local") return null;
          return (
            <div key={id} className="space-y-1">
              {label ? (
                <div className="text-xs font-medium text-muted-foreground">
                  {t(label)}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-1.5">
                {visible.map(({ preset: { id, Logo }, name }) => (
                  <ProviderTag key={id} value={id}>
                    <Logo size={16} className="size-4" aria-hidden />
                    <span className="wrap-anywhere">{name}</span>
                  </ProviderTag>
                ))}
                {id === "local" ? (
                  <ProviderTag value={customProviderId}>
                    <PlusIcon aria-hidden />
                    <Trans comment="手动配置一个没有供应商预设的文本模型服务">
                      自定义连接
                    </Trans>
                  </ProviderTag>
                ) : null}
              </div>
            </div>
          );
        })}
      </RadioGroup>
    </div>
  );
}

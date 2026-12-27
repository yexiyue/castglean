import { useLingui } from "@lingui/react/macro";
import { Fragment, type ReactNode } from "react";
import type { LibraryVoice, VoiceRef } from "@/lib/bindings";
import { AppState } from "@/components/app-state";
import { LibraryIcon } from "@/components/icons";
import { ModelLogo } from "@/components/models/model-logo";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
} from "@/components/ui/combobox";
export type VoiceChoice = {
  key: string;
  voice: VoiceRef;
  name: string;
  source: string;
  description?: string;
  playable: boolean;
  transcript?: string;
  asset?: LibraryVoice;
};

export function choiceId(choice: VoiceChoice) {
  return choice.voice.kind === "library" ? choice.voice.id : choice.voice.voice;
}

export type VoiceGroup = {
  id: string;
  name: string;
  backend?: string;
  items: VoiceChoice[];
};

export function VoiceCombobox({
  groups,
  selected,
  current,
  triggerLabel,
  open,
  defaultOpen,
  onOpenChange,
  onChoice,
  secondaryAction,
  disabled,
}: {
  groups: VoiceGroup[];
  selected?: VoiceChoice;
  triggerLabel?: string;
  current: VoiceRef | null;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onChoice: (voice: VoiceRef) => void;
  secondaryAction?: ReactNode;
  disabled: boolean;
}) {
  const { t } = useLingui();
  return (
    <Combobox
      items={groups}
      defaultInputValue=""
      value={selected ?? null}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      onValueChange={(choice) => {
        if (choice) onChoice(choice.voice);
      }}
      itemToStringLabel={(choice) => choice.name}
      isItemEqualToValue={(item, value) => item.key === value.key}
      filter={(choice: VoiceChoice, query) =>
        `${choice.name} ${choice.source} ${choiceId(choice)} ${choice.description ?? ""}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())
      }
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <ComboboxTrigger
          render={
            <Button
              variant="outline"
              className="min-w-0 flex-1 justify-between"
            />
          }
          aria-label={t`选择音色`}
          title={selected?.name}
          disabled={disabled}
        >
          <span className="min-w-0 truncate">
            {triggerLabel ??
              selected?.name ??
              (current ? t`当前音色不可用，重新选择` : t`选择音色`)}
          </span>
        </ComboboxTrigger>
        {secondaryAction}
      </div>
      <ComboboxContent
        aria-label={t`选择音色`}
        className="flex flex-col data-[slot=combobox-content]:w-[max(22rem,var(--anchor-width))] data-[slot=combobox-content]:min-w-0 *:data-[slot=input-group]:m-2 *:data-[slot=input-group]:mb-0 *:data-[slot=input-group]:shrink-0"
      >
        <ComboboxInput
          showTrigger={false}
          aria-label={t`搜索音色`}
          placeholder={t`搜索音色名称或 ID`}
        />
        <ComboboxEmpty className="px-2">
          <AppState
            kind={groups.length > 0 ? "search" : "empty"}
            compact
            className="min-h-32"
            title={
              groups.length > 0
                ? t`没有匹配的音色。`
                : t`没有可选择的音色，请在音色中心或模型中心准备。`
            }
          />
        </ComboboxEmpty>
        <ComboboxList className="min-h-0 scroll-py-2 p-2">
          {(group: VoiceGroup, index: number) => (
            <Fragment key={group.id}>
              {index > 0 && <ComboboxSeparator className="mx-0 my-2" />}
              <ComboboxGroup items={group.items}>
                <ComboboxLabel className="mb-1 flex items-center gap-2 py-1 font-medium">
                  {group.backend ? (
                    <ModelLogo backend={group.backend} size="sm" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex size-6 shrink-0 items-center justify-center"
                    >
                      <LibraryIcon className="size-4" />
                    </span>
                  )}
                  <span className="min-w-0 wrap-anywhere">{group.name}</span>
                </ComboboxLabel>
                <ComboboxCollection>
                  {(choice: VoiceChoice) => (
                    <ComboboxItem
                      key={choice.key}
                      value={choice}
                      aria-label={t`选择音色「${choice.name}」，来源：${choice.source}，ID：${choiceId(choice)}`}
                      className="min-h-8 pl-5"
                    >
                      <span className="min-w-0 wrap-anywhere">
                        {choice.name}
                        {choice.description && (
                          <span className="block text-xs text-muted-foreground">
                            {choice.description}
                          </span>
                        )}
                      </span>
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            </Fragment>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

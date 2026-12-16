import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { cn } from "cn";
import { type RefObject, useId, useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import { RefreshCwIcon } from "@/components/icons";
import { ListResults } from "@/components/resource-list";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { SearchInput } from "@/components/ui/search-input";
import { Skeleton } from "@/components/ui/skeleton";
import type { ListedModel, LlmModel } from "@/lib/bindings";
import {
  compactTokens,
  LlmModelLabel,
  matchesLlmModel,
} from "./llm-model-label";

export function LlmModelCatalog({
  open,
  onOpenChange,
  entries,
  alreadyAdded,
  availableSlots,
  fromPreset,
  refreshing,
  error,
  returnFocus,
  onRefresh,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly ListedModel[];
  alreadyAdded: ReadonlySet<string>;
  availableSlots: number;
  fromPreset: boolean;
  refreshing: boolean;
  error: string | null;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onRefresh: () => void;
  onApply: (models: LlmModel[]) => void;
}) {
  const { t } = useLingui();
  const groupId = useId();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLFieldSetElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [onlySelected, setOnlySelected] = useState(false);
  const unique = Array.from(
    new Map(entries.map((entry) => [entry.model.modelId, entry])).values(),
  );
  const selectedEntries = unique.filter(
    ({ model }) =>
      selected.has(model.modelId) && !alreadyAdded.has(model.modelId),
  );
  const filtered = unique.filter(
    ({ model }) =>
      matchesLlmModel(model, query) &&
      (!onlySelected ||
        (selected.has(model.modelId) && !alreadyAdded.has(model.modelId))),
  );
  const count = selectedEntries.length;
  const initialLoading = refreshing && unique.length === 0;
  const loadingLabel = t`正在获取模型列表…`;

  function close() {
    setQuery("");
    setSelected(new Set());
    setOnlySelected(false);
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent
        scrollable="large"
        padding="none"
        initialFocus={search}
        finalFocus={returnFocus}
      >
        <DialogHeader>
          <DialogTitle>
            <Trans
              context="LLM service model selection"
              comment="批量选择要加入连接草稿的文本模型"
            >
              选择模型
            </Trans>
          </DialogTitle>
          <DialogDescription>
            {fromPreset ? (
              <Trans>预设候选来自厂商文档，实际可用性取决于套餐和账号。</Trans>
            ) : (
              <Trans>勾选要加入此连接的模型。</Trans>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4">
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <SearchInput
              ref={search}
              value={query}
              aria-label={t({
                message: "搜索模型",
                comment: "按显示名称或模型 ID 筛选文本模型",
              })}
              placeholder={t({
                message: "搜索模型名称或 ID…",
                comment: "模型列表搜索框提示",
              })}
              className="min-w-36 flex-1"
              onValueChange={(value) => {
                setQuery(value);
                if (list.current) list.current.scrollTop = 0;
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshCwIcon
                data-icon="inline-start"
                aria-hidden
                className={cn(refreshing && "motion-safe:animate-spin")}
              />
              <Trans comment="用当前草稿重新获取厂商模型列表">刷新列表</Trans>
            </Button>
          </div>
          <span className="sr-only" role="status">
            {refreshing && !initialLoading ? loadingLabel : null}
          </span>
          {error && unique.length > 0 ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              <Plural value={filtered.length} one="# 个模型" other="# 个模型" />
            </span>
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${groupId}-selected`}
                checked={onlySelected}
                onCheckedChange={setOnlySelected}
              />
              <FieldLabel htmlFor={`${groupId}-selected`}>
                <Trans comment="模型选择器筛选选中的未添加项目">仅看已选</Trans>
              </FieldLabel>
            </div>
          </div>
          <ListResults
            className="min-h-36 border-y"
            loadingLabel={initialLoading ? loadingLabel : undefined}
          >
            {initialLoading ? (
              <ul className="divide-y divide-border">
                {[1, 2, 3].map((row) => (
                  <li
                    key={row}
                    className="flex min-h-12 items-center gap-3 px-3"
                  >
                    <Skeleton className="size-4 shrink-0" />
                    <Skeleton className="h-4 w-32 max-w-full" />
                  </li>
                ))}
              </ul>
            ) : error && unique.length === 0 ? (
              <AppState
                kind="error"
                compact
                title={error}
                actions={
                  <Button variant="outline" size="sm" onClick={onRefresh}>
                    <Trans>重试读取</Trans>
                  </Button>
                }
              />
            ) : filtered.length === 0 ? (
              <AppState
                kind={unique.length ? "search" : "empty"}
                compact
                title={
                  unique.length ? (
                    <Trans>当前筛选下没有匹配的模型。</Trans>
                  ) : (
                    <Trans>服务未返回模型，可手动添加。</Trans>
                  )
                }
                actions={
                  unique.length ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setQuery("");
                        setOnlySelected(false);
                      }}
                    >
                      <Trans>清除筛选</Trans>
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <FieldSet
                ref={list}
                disabled={refreshing}
                className="block min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:outline-ring"
              >
                <FieldLegend className="sr-only">
                  <Trans comment="模型选择对话框内的复选框组名称">
                    可选模型
                  </Trans>
                </FieldLegend>
                <ul className="list-disc divide-y divide-border marker:text-transparent">
                  {filtered.map((entry) => {
                    const { modelId } = entry.model;
                    const configured = alreadyAdded.has(modelId);
                    const checked = selected.has(modelId);
                    return (
                      <CatalogModelOption
                        key={modelId}
                        entry={entry}
                        configured={configured}
                        checked={checked}
                        disabled={
                          configured || (!checked && count >= availableSlots)
                        }
                        onCheckedChange={(next) =>
                          setSelected((current) => {
                            const updated = new Set(current);
                            if (next) updated.add(modelId);
                            else updated.delete(modelId);
                            return updated;
                          })
                        }
                      />
                    );
                  })}
                </ul>
              </FieldSet>
            )}
          </ListResults>
        </div>
        <DialogFooter className="items-center">
          <span className="mr-auto text-xs text-muted-foreground tabular-nums">
            <Plural value={count} one="已选 # 个" other="已选 # 个" />
          </span>
          <Button variant="outline" onClick={close}>
            <Trans comment="关闭模型选择器并丢弃此次勾选">取消</Trans>
          </Button>
          <Button
            disabled={!count || count > availableSlots || refreshing}
            onClick={() => {
              onApply(selectedEntries.map(({ model }) => model));
              close();
            }}
          >
            <Trans comment="将选择器勾选项加入当前连接草稿">加入所选模型</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CatalogModelOption({
  entry: { model, outputLimit },
  configured,
  checked,
  disabled,
  onCheckedChange,
}: {
  entry: ListedModel;
  configured: boolean;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <li
      className={cn(
        "flex min-h-12 items-center gap-3 pl-3 hover:bg-muted/40 has-[:focus-visible]:bg-muted/50",
        checked && "bg-muted/50",
      )}
    >
      <Checkbox
        id={id}
        checked={configured || checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
      <FieldLabel
        htmlFor={id}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 py-2 pr-3"
      >
        <LlmModelLabel model={model} className="flex-1 basis-40" />
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
          {configured ? (
            <Trans comment="此模型已在连接草稿中">已添加</Trans>
          ) : (
            <>
              {model.contextWindow ? (
                <span>
                  <Trans comment="厂商返回的模型上下文容量">
                    上下文 {compactTokens(model.contextWindow)}
                  </Trans>
                </span>
              ) : null}
              {outputLimit ? (
                <span>
                  <Trans comment="厂商返回的输出能力上限，仅用于显示">
                    输出上限 {compactTokens(outputLimit)}
                  </Trans>
                </span>
              ) : null}
            </>
          )}
        </span>
      </FieldLabel>
    </li>
  );
}

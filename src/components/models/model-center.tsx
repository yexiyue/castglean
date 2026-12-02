import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import { DetailHero } from "@/components/detail-hero";
import { CudaRuntimeControl } from "@/components/models/cuda-runtime-control";
import {
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
} from "@/components/icons";
import { type ListView, ListViewMenu } from "@/components/list-view-menu";
import { ModelLogo } from "@/components/models/model-logo";
import { ModelProperties } from "@/components/models/model-properties";
import {
  ListProgressBar,
  ListTransferText,
  ModelFailureNotice,
  ResourceProgressPanel,
} from "@/components/models/model-resource-feedback";
import { OpenModelCacheButton } from "@/components/models/open-model-cache-button";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import { PageShell } from "@/components/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DesignResources } from "@/components/voices/design-resources";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type { ModelPreparationPlan } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { useDesktopSession, useWorkspaceState } from "@/lib/desktop-session";
import type { ModelEntry } from "@/lib/models";
import {
  failureKind,
  formatBytes,
  insufficientSpace,
  modelId,
  variantOf,
} from "@/lib/models";
import { cn } from "@/lib/utils";

type ModelEntryProps = { entry: ModelEntry };

function CapabilityBadges({ entry }: ModelEntryProps): ReactElement | null {
  const { t } = useLingui();
  const labels = [
    entry.capabilities.preset &&
      t({ comment: "模型可用的声音能力", message: "预置音色" }),
    entry.capabilities.reference_cloning &&
      t({ comment: "从参考录音创建声音的模型能力", message: "参考克隆" }),
    entry.capabilities.style &&
      t({ comment: "支持风格指令的模型能力", message: "风格指令" }),
  ].filter((label) => typeof label === "string");
  if (!labels.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {labels.map((label) => (
        <span key={label} className="text-xs text-muted-foreground">
          {label}
        </span>
      ))}
    </div>
  );
}

export function ModelCenter(): ReactElement {
  const { t } = useLingui();
  const { openSettings } = useDesktopSession();
  const { model: selectedId } = useSearch({ from: "/models" });
  const navigate = useNavigate({ from: "/models" });
  const resources = useModelResources();
  const studio = useVoiceStudio();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("speech");
  const [view, setView] = useWorkspaceState<ListView>(
    "models",
    "listView",
    "table",
  );
  const [preparation, setPreparation] = useState<{ entry: ModelEntry } | null>(
    null,
  );
  const preparationRef = useRef(preparation);
  const preparing = preparation?.entry ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const [actionIssue, setActionIssue] = useState<{
    modelId: string;
    message: string;
  } | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [storage, setStorage] = useState<ModelPreparationPlan | null>(null);

  function setPreparing(entry: ModelEntry | null) {
    const next = entry ? { entry } : null;
    preparationRef.current = next;
    setPreparation(next);
    setStorage(null);
    setActionIssue(null);
  }

  // 确认对话打开时取存储概览（缓存目录 + 可用空间）。
  useEffect(() => {
    if (!preparing) return;
    let active = true;
    commands
      .modelPreparationPlan(preparing.backend, preparing.model || null)
      .then((next) => {
        if (active && preparationRef.current === preparation) setStorage(next);
      })
      .catch(() => {
        if (active && preparationRef.current === preparation)
          setActionIssue({
            modelId: modelId(preparing),
            message: t({ message: "无法获取资源准备计划，请关闭后重试。" }),
          });
      });
    return () => {
      active = false;
    };
  }, [preparation, preparing, t]);

  const entries = resources.entries;
  const selected = entries.find((entry) => modelId(entry) === selectedId);
  const selectedFailure = selected ? failureKind(selected.resource) : null;
  const visible = entries.filter((entry) =>
    `${entry.name} ${entry.backend} ${entry.model}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );

  function reportIssue(entry: ModelEntry, message: string): void {
    setActionIssue({ modelId: modelId(entry), message });
  }

  async function stopPrepare(
    entry: ModelEntry,
    action: "pause" | "cancel",
  ): Promise<void> {
    const id = modelId(entry);
    setActionIssue(null);
    setBusy(id);
    try {
      if (action === "pause")
        await commands.pausePrepare(entry.backend, entry.model);
      else await commands.cancelPrepare(entry.backend, entry.model);
    } catch {
      const message =
        action === "pause"
          ? t({
              comment: "暂停下载命令失败时提示",
              message: "暂停下载失败，请重试。",
            })
          : t({
              comment: "取消下载命令失败时提示",
              message: "取消下载失败，请重试。",
            });
      reportIssue(entry, message);
    } finally {
      setBusy((current) => (current === id ? null : current));
    }
  }

  const startPrepare = async (entry: ModelEntry) => {
    if (!storage || !preparation) return;
    const current = () => preparationRef.current === preparation;
    const id = modelId(entry);
    setActionIssue(null);
    setBusy(id);
    try {
      const outcome = await commands.prepareModel(
        entry.backend,
        entry.model || null,
        storage.fingerprint,
      );
      if (outcome === "PlanChanged") {
        if (!current()) return;
        const plan = await commands.modelPreparationPlan(
          entry.backend,
          entry.model || null,
        );
        if (!current()) return;
        setStorage(plan);
        reportIssue(
          entry,
          t({ message: "资源计划已变化，请查看更新后的需求并重新确认。" }),
        );
        return;
      }
      const space = insufficientSpace(outcome);
      if (space) {
        const message = t({
          comment: "磁盘空间不足提示，后接所需/可用体积",
          message: "可用空间不足，可调整存储位置后重试。",
        });
        if (current())
          reportIssue(
            entry,
            `${message}（${formatBytes(space.required)} / ${formatBytes(space.available)}）`,
          );
        return;
      }
      if (current()) setPreparing(null);
      await resources.refresh();
    } catch (cause) {
      if (current())
        reportIssue(entry, t({ message: "准备任务未能发起，请重试。" }));
      console.error("prepare failed", cause);
    } finally {
      setBusy((busyModel) => (busyModel === id ? null : busyModel));
    }
  };

  const startVerify = async (entry: ModelEntry) => {
    setActionIssue(null);
    setVerifying(modelId(entry));
    try {
      await commands.verifyModel(entry.backend, entry.model || null);
    } catch (cause) {
      reportIssue(
        entry,
        t({
          message: "模型验证未完成，请重试验证；若仍然失败，请重新准备资源。",
        }),
      );
      console.error("verify failed", cause);
    } finally {
      setVerifying(null);
    }
  };

  return (
    <PageShell
      active="models"
      fill="scroll"
      title={t({ comment: "应用级共享模型资源页面标题", message: "模型中心" })}
      description={t({ message: "准备制作所需的模型，声音和工程保持独立。" })}
      navigation={
        isTauri() ? (
          <Tabs
            value={category}
            onValueChange={(value) => {
              setCategory(String(value));
              // 切换分类时关闭可能打开的模型详情，避免弹窗跨分类残留。
              if (selectedId !== undefined)
                void navigate({
                  search: (prev) => ({ ...prev, model: undefined }),
                });
            }}
          >
            <TabsList variant="line">
              <TabsTrigger value="speech">
                <Trans comment="用于生成朗读音频的模型分类">语音合成</Trans>
              </TabsTrigger>
              <TabsTrigger value="design">
                <Trans comment="用于从描述生成声音的模型分类">音色设计</Trans>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        ) : undefined
      }
      actions={
        <Button
          variant="outline"
          data-settings-opener="model-storage"
          onClick={(event) => openSettings("storage", event.currentTarget)}
        >
          <FolderIcon data-icon="inline-start" />
          <Trans comment="打开应用资源存储偏好">存储设置</Trans>
        </Button>
      }
    >
      <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-4 p-5">
        {isTauri() && category === "speech" && <CudaRuntimeControl />}
        {isTauri() && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SearchInput
              className="w-64 max-w-full"
              aria-label={t({
                comment: "按名称或用途筛选模型",
                message: "搜索模型",
              })}
              placeholder={t({ message: "名称或模型用途…" })}
              value={query}
              disabled={
                !isTauri() ||
                (category === "speech"
                  ? entries.length === 0
                  : studio.engines.length === 0)
              }
              onValueChange={setQuery}
            />
            <ListViewMenu value={view} onChange={setView} />
          </div>
        )}

        {!isTauri() ? (
          <BrowserPreviewGuide
            className="min-h-80"
            summary={
              <Trans>
                模型下载、进度与可用性验证需要读取本机资源，请在桌面应用中使用。
              </Trans>
            }
          />
        ) : category === "design" ? (
          <DesignResources studio={studio} query={query} view={view} />
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 flex-1 flex-col">
              {resources.loading ? (
                <AppState
                  anchored
                  kind="loading"
                  title={<Trans>正在读取模型目录…</Trans>}
                />
              ) : resources.error ? (
                <AppState
                  anchored
                  kind="error"
                  title={<Trans>模型目录读取失败</Trans>}
                  actions={
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void resources.refresh()}
                    >
                      <Trans>重试读取</Trans>
                    </Button>
                  }
                />
              ) : !visible.length ? null : view === "cards" ? (
                <section
                  className="grid resource-card-columns gap-4"
                  aria-label={t({
                    comment: "语音合成模型卡片目录",
                    message: "模型",
                  })}
                >
                  {visible.map((entry) => {
                    const id = modelId(entry);
                    return (
                      <section
                        key={id}
                        data-model-id={id}
                        aria-label={entry.name}
                        className={cn(
                          "relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-card p-4 transition-colors hover:border-ring/50",
                          selectedId === id && "border-ring/60 bg-accent/30",
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <ModelLogo backend={entry.backend} />
                          <div className="min-w-0 flex-1">
                            <h2 className="text-sm font-medium">
                              {entry.name}
                            </h2>
                            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
                              <span>
                                {`${entry.voices} ${t({
                                  comment: "模型预置音色数量的单位词",
                                  message: "个音色",
                                })}`}
                              </span>
                              <ListTransferText state={entry.resource} />
                            </p>
                          </div>
                          <ResourceStateBadge resource={entry.resource} />
                        </div>
                        <CapabilityBadges entry={entry} />
                        <div className="mt-auto flex justify-end pt-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() =>
                              void navigate({ search: { model: id } })
                            }
                          >
                            <Trans comment="查看模型资源、能力和准备操作">
                              管理模型
                            </Trans>
                            <ChevronRightIcon data-icon="inline-end" />
                          </Button>
                        </div>
                        <ListProgressBar state={entry.resource} />
                      </section>
                    );
                  })}
                </section>
              ) : (
                <div className="@container min-w-0">
                  <div
                    aria-hidden="true"
                    className="hidden gap-4 border-b px-3 py-2 text-xs text-muted-foreground @min-[560px]:grid @min-[560px]:resource-model-columns"
                  >
                    <span>
                      <Trans comment="模型列表的名称列">模型名称</Trans>
                    </span>
                    <span>
                      <Trans comment="模型列表的能力列">能力</Trans>
                    </span>
                    <span>
                      <Trans comment="模型列表的预置音色数量列">音色</Trans>
                    </span>
                    <span>
                      <Trans comment="模型资源状态列">资源状态</Trans>
                    </span>
                    <span />
                  </div>
                  <ul className="border-b border-border">
                    {visible.map((entry) => {
                      const id = modelId(entry);
                      const active = selectedId === id;
                      return (
                        <li
                          key={id}
                          data-model-id={id}
                          aria-label={entry.name}
                          className={cn(
                            "relative overflow-hidden border-b border-border last:border-b-0",
                            active ? "bg-accent/30" : "hover:bg-accent/40",
                          )}
                        >
                          <button
                            type="button"
                            aria-label={entry.name}
                            aria-haspopup="dialog"
                            onClick={() =>
                              void navigate({ search: { model: id } })
                            }
                            className="grid w-full items-center gap-x-4 gap-y-2 rounded-md p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[560px]:resource-model-columns"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <ModelLogo backend={entry.backend} size="sm" />
                              <span className="truncate text-sm font-medium">
                                {entry.name}
                              </span>
                            </div>
                            <div className="col-span-2 min-w-0 text-xs text-muted-foreground @min-[560px]:col-span-1">
                              <CapabilityBadges entry={entry} />
                            </div>
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {entry.voices}
                            </span>
                            <div className="flex flex-col items-start gap-1">
                              <ResourceStateBadge resource={entry.resource} />
                              <ListTransferText
                                state={entry.resource}
                                className="text-xs text-muted-foreground tabular-nums"
                              />
                            </div>
                            <span className="justify-self-end text-muted-foreground">
                              <ChevronRightIcon
                                aria-hidden="true"
                                className="size-4"
                              />
                            </span>
                          </button>
                          <ListProgressBar state={entry.resource} />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {!resources.loading &&
                !resources.error &&
                visible.length === 0 &&
                entries.length > 0 && (
                  <AppState
                    kind="search"
                    title={<Trans>没有匹配的模型</Trans>}
                    actions={
                      <Button variant="outline" onClick={() => setQuery("")}>
                        <Trans comment="重置搜索关键词">清除搜索</Trans>
                      </Button>
                    }
                  />
                )}
              {!resources.loading &&
                entries.length === 0 &&
                !resources.error && (
                  <AppState
                    kind="empty"
                    title={<Trans>本构建没有编译进任何模型</Trans>}
                    description={
                      <Trans>
                        模型目录由应用构建决定；重新构建时选择需要的声音引擎。
                      </Trans>
                    }
                  />
                )}
            </div>

            <Dialog
              open={!!selected}
              onOpenChange={(open) => {
                if (!open) {
                  setActionIssue(null);
                  void navigate({ search: {} });
                }
              }}
            >
              <DialogContent padding="none" className="sm:max-w-lg">
                {selected && (
                  <>
                    {/* Hero 卡头：标识 + 状态 + 元信息，全宽色带构成“档案卡”的第一层。 */}
                    <DetailHero>
                      <div className="flex min-w-0 items-center gap-3 pr-8">
                        <ModelLogo backend={selected.backend} size="lg" />
                        <div className="min-w-0 flex-1">
                          <DialogTitle className="truncate">
                            {selected.name}
                          </DialogTitle>
                          <DialogDescription className="truncate">
                            {`${selected.backend}/${selected.model || "—"}`}
                          </DialogDescription>
                        </div>
                        <ResourceStateBadge resource={selected.resource} />
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                        <span>
                          {`${selected.voices} ${t({
                            comment: "模型预置音色数量的单位词",
                            message: "个音色",
                          })}`}
                        </span>
                        <CapabilityBadges entry={selected} />
                      </div>
                    </DetailHero>
                    <div className="flex flex-col gap-4 px-5 pt-4">
                      {actionIssue?.modelId === modelId(selected) &&
                        !preparing && (
                          <p role="alert" className="text-sm text-destructive">
                            {actionIssue.message}
                          </p>
                        )}
                      {/* 状态层（最优先）：进行中的传输/准备单独成卡片，其余状态由头部徽章表达。 */}
                      {["Downloading", "Preparing", "Paused"].includes(
                        variantOf(selected.resource),
                      ) && (
                        <div className="rounded-xl bg-muted/40 p-4">
                          <ResourceProgressPanel resource={selected.resource} />
                        </div>
                      )}
                      {selectedFailure && (
                        <ModelFailureNotice
                          failure={selectedFailure}
                          onOpenSettings={() => openSettings("storage")}
                        />
                      )}
                      {selected.unavailable_reason && (
                        <p
                          role="status"
                          className="text-xs text-muted-foreground"
                        >
                          {selected.unavailable_reason ===
                          "NoCompiledDevice" ? (
                            <Trans>当前构建未包含此模型可用的计算设备。</Trans>
                          ) : (
                            <Trans>本机没有此模型可用的计算设备。</Trans>
                          )}
                        </p>
                      )}
                      {/* 参考层：属性直接排布，分组图标与主次分级提供层次。 */}
                      <ModelProperties entry={selected} />
                      <p className="pb-1 text-xs leading-5 text-muted-foreground">
                        <Trans>
                          准备模型不会更改工程的模型选择，也不会替换角色音色。
                        </Trans>
                      </p>
                    </div>
                    <DialogFooter className="m-0">
                      {selected.capabilities.reference_cloning && (
                        <Link
                          to="/voices/new"
                          search={{ model: modelId(selected) }}
                          className={buttonVariants({ variant: "outline" })}
                        >
                          <Trans comment="用该模型进入音色创建">创建音色</Trans>
                        </Link>
                      )}
                      <PrepareActions
                        entry={selected}
                        busy={busy === modelId(selected)}
                        verifying={verifying === modelId(selected)}
                        onPrepare={() => setPreparing(selected)}
                        onPause={() => stopPrepare(selected, "pause")}
                        onResume={() => setPreparing(selected)}
                        onCancel={() => stopPrepare(selected, "cancel")}
                        onVerify={() => void startVerify(selected)}
                      />
                    </DialogFooter>
                  </>
                )}
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      <Dialog
        open={!!preparing}
        onOpenChange={(open) => {
          if (!open) {
            setPreparing(null);
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <Trans comment="模型下载前的确认对话框标题">准备模型资源</Trans>
            </DialogTitle>
            <DialogDescription>
              {preparing
                ? `${preparing.name}（${preparing.backend}/${preparing.model}）`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {preparing && actionIssue?.modelId === modelId(preparing) && (
            <p role="alert" className="text-sm text-destructive">
              {actionIssue.message}
            </p>
          )}
          <dl className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">
                <Trans comment="该模型尚需下载的体积">待下载体积</Trans>
              </dt>
              <dd>{storage ? formatBytes(storage.download_bytes) : "—"}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">
                <Trans comment="下载缓存所在目录">存储位置</Trans>
              </dt>
              <dd className="max-w-3/5 truncate" title={storage?.cache_dir}>
                {storage?.cache_dir ?? "—"}
                <OpenModelCacheButton />
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">
                <Trans comment="存储位置所在磁盘的可用空间">可用空间</Trans>
              </dt>
              <dd>{storage ? formatBytes(storage.available_bytes) : "—"}</dd>
            </div>
          </dl>
          <dl className="flex flex-col gap-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt>
                <Trans comment="资源准备确认中的保守空间估算">
                  峰值额外空间
                </Trans>
              </dt>
              <dd>
                {storage ? formatBytes(storage.peak_additional_bytes) : "—"}
              </dd>
            </div>
          </dl>
          <p className="text-sm leading-6 text-muted-foreground">
            <Trans>
              将复用已校验的缓存，下载缺少的资源，完整校验后才会就绪。
            </Trans>
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setPreparing(null);
              openSettings("storage");
            }}
          >
            <Trans comment="打开应用资源存储偏好">存储设置</Trans>
          </Button>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>
              <Trans comment="关闭资源准备确认，不发起下载">取消</Trans>
            </DialogClose>
            <Button
              disabled={
                !preparing ||
                busy === modelId(preparing) ||
                !storage ||
                (storage.available_bytes != null &&
                  storage.available_bytes <
                    (storage.peak_additional_bytes ?? 0))
              }
              onClick={() => preparing && void startPrepare(preparing)}
            >
              <DownloadIcon data-icon="inline-start" />
              {busy ? (
                <Trans comment="正在向宿主提交模型准备任务">正在提交…</Trans>
              ) : (
                <Trans comment="确认开始下载模型资源">开始准备</Trans>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

function PrepareActions({
  entry,
  busy,
  verifying,
  onPrepare,
  onPause,
  onResume,
  onCancel,
  onVerify,
}: {
  entry: ModelEntry;
  busy: boolean;
  verifying: boolean;
  onPrepare: () => void;
  onPause: () => Promise<void>;
  onResume: () => void;
  onCancel: () => Promise<void>;
  onVerify: () => void;
}): ReactElement {
  const variant = variantOf(entry.resource);
  if (variant === "Preparing") {
    const cancelling =
      typeof entry.resource !== "string" &&
      entry.resource.Preparing?.phase === "Cancelling";
    return (
      <Button
        variant="outline"
        disabled={busy || cancelling}
        onClick={() => void onCancel()}
      >
        <SquareIcon data-icon="inline-start" />
        <Trans comment="取消模型准备并等待后台转换退出">取消准备</Trans>
      </Button>
    );
  }
  if (variant === "Downloading") {
    return (
      <>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void onPause()}
        >
          <PauseIcon data-icon="inline-start" />
          <Trans comment="停止网络请求，保存断点和任务">暂停下载</Trans>
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void onCancel()}>
          <SquareIcon data-icon="inline-start" />
          <Trans comment="取消任务，已下载的缓存仍保留">取消下载</Trans>
        </Button>
      </>
    );
  }
  if (variant === "Paused") {
    return (
      <>
        <Button disabled={busy} onClick={onResume}>
          <PlayIcon data-icon="inline-start" />
          {typeof entry.resource !== "string" && entry.resource.Interrupted ? (
            <Trans comment="重新确认中断的模型准备计划">继续准备</Trans>
          ) : (
            <Trans comment="从保存的下载断点恢复任务">继续下载</Trans>
          )}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void onCancel()}>
          <Trans comment="移除暂停任务记录，保留共享缓存">取消下载</Trans>
        </Button>
      </>
    );
  }
  if (variant === "Ready") {
    return (
      <>
        <Button
          disabled={verifying || entry.available_devices.length === 0}
          onClick={onVerify}
        >
          {verifying ? (
            <Trans comment="加载验证进行中">正在验证…</Trans>
          ) : (
            <Trans comment="加载一次模型以验证可用，随后释放">验证可用性</Trans>
          )}
        </Button>
        <Link
          to="/voices"
          search={{ model: modelId(entry), library: "preset" }}
          className={buttonVariants({ variant: "outline" })}
        >
          <Trans comment="查看该模型随附的声音">浏览预置音色</Trans>
        </Link>
      </>
    );
  }
  const isRetry = variant === "Failed" || variant === "Partial";
  let label = <Trans comment="确认需求后准备模型资源">准备模型</Trans>;
  if (variant === "Partial") {
    label = <Trans comment="重新确认后补齐模型资源">继续准备</Trans>;
  } else if (variant === "Failed") {
    label = <Trans comment="重新确认失败的模型准备任务">重试准备</Trans>;
  }
  return (
    <Button disabled={busy} onClick={onPrepare}>
      {isRetry ? (
        <RotateCcwIcon data-icon="inline-start" />
      ) : (
        <DownloadIcon data-icon="inline-start" />
      )}
      {label}
    </Button>
  );
}

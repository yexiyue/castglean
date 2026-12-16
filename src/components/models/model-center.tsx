import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import { DetailHero } from "@/components/detail-hero";
import {
  AudioWaveformIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
} from "@/components/icons";
import { CudaRuntimeControl } from "@/components/models/cuda-runtime-control";
import { ModelLogo } from "@/components/models/model-logo";
import { ModelProperties } from "@/components/models/model-properties";
import {
  ListTransferText,
  listProgress,
  listTransferLabel,
  ModelFailureNotice,
  ResourceProgressPanel,
} from "@/components/models/model-resource-feedback";
import { OpenModelCacheButton } from "@/components/models/open-model-cache-button";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import {
  ModelRecommendationBlockers,
  RecommendationBadge,
  type RecommendationKind,
  useRecommendationReason,
} from "@/components/models/speech-recommendation";
import { PageShell } from "@/components/page-shell";
import {
  ListCard,
  ListCardSkeletons,
  ListCards,
  ListPage,
  ListPagination,
  ListRefreshError,
  ListRefreshing,
  ListResults,
  ListSkeletonRows,
  ListTable,
  ListToolbar,
  type ListView,
  ListViewToggle,
  openFromRow,
} from "@/components/resource-list";
import { Button, buttonVariants, PlainButton } from "@/components/ui/button";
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
import { Skeleton } from "@/components/ui/skeleton";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DesignResources } from "@/components/voices/design-resources";
import { useListPagination } from "@/hooks/use-list-pagination";
import { useModelResources } from "@/hooks/use-model-resources";
import { useTtsRecommendation } from "@/hooks/use-tts-recommendation";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type { InferenceDevice, ModelPreparationPlan } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { useDesktopSession, useWorkspaceState } from "@/lib/desktop-session";
import type { ModelEntry } from "@/lib/models";
import {
  failureKind,
  findModel,
  formatBytes,
  insufficientSpace,
  modelCategory,
  modelId,
  variantOf,
} from "@/lib/models";

type ModelEntryProps = { entry: ModelEntry };

/** 模型能力：一行以间隔点分隔的次要文字，字号与颜色随所在容器。 */
function CapabilityBadges({ entry }: ModelEntryProps): ReactElement | null {
  const { t } = useLingui();
  if (modelCategory(entry) === "analysis") return <span>{t`情绪分类`}</span>;
  const labels = [
    entry.capabilities.preset &&
      t({ comment: "模型可用的声音能力", message: "预置音色" }),
    entry.capabilities.reference_cloning &&
      t({ comment: "从参考录音创建声音的模型能力", message: "参考克隆" }),
    entry.capabilities.style &&
      t({ comment: "支持风格指令的模型能力", message: "风格指令" }),
  ].filter((label) => typeof label === "string");
  if (!labels.length) return null;
  return <span>{labels.join(" · ")}</span>;
}

export function ModelCenter(): ReactElement {
  const { t } = useLingui();
  const { openSettings } = useDesktopSession();
  const { model: selectedId } = useSearch({ from: "/models" });
  const navigate = useNavigate({ from: "/models" });
  const resources = useModelResources("all");
  const studio = useVoiceStudio();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("speech");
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
  const initialLoading = resources.loading && !resources.hasSnapshot;
  const loadingLabel = t`正在读取模型目录…`;
  const errorTitle = t`模型目录读取失败`;
  const retry = (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void resources.refresh()}
    >
      <Trans>重试读取</Trans>
    </Button>
  );
  const selected = findModel(entries, selectedId);
  // 从链接打开详情时，底下的列表也应显示该模型所属的分类。
  const category = selected ? modelCategory(selected) : tab;
  const isAnalysis = category === "analysis";
  const isDesign = category === "design";
  const selectedFailure = selected ? failureKind(selected.resource) : null;
  const prepareSpaceShort =
    storage != null &&
    storage.available_bytes != null &&
    storage.available_bytes < (storage.peak_additional_bytes ?? 0);
  const capability = isAnalysis ? t`情绪分类` : "";
  const search = query.trim().toLocaleLowerCase();
  const visible = entries.filter(
    (entry) =>
      modelCategory(entry) === category &&
      `${entry.name} ${entry.backend} ${entry.model} ${capability}`
        .toLocaleLowerCase()
        .includes(search),
  );
  const listLabel = isAnalysis
    ? t`文本分析模型`
    : t({
        comment: "语音合成模型列表与分页导航的名称",
        message: "语音合成模型",
      });
  const pagination = useListPagination({
    scope: "models",
    total: visible.length,
    resetKey: `${category}/${search}`,
  });
  const { recommendation: advice } = useTtsRecommendation(
    category === "speech",
    null,
    null,
    null,
    null,
  );
  const reasonOf = useRecommendationReason();
  // 一个朗读模型都没就绪时，才在推荐先准备（与轻量备选）的模型行上标记并写明依据。
  const prepare =
    advice?.primary && !advice.primary.ready
      ? {
          primary: advice.primary,
          lighter:
            advice.lighter && !advice.lighter.ready ? advice.lighter : null,
        }
      : null;
  const markerOf = (entry: ModelEntry): RecommendationKind | null =>
    prepare?.primary.backend === entry.backend &&
    prepare.primary.model === entry.model
      ? "primary"
      : prepare?.lighter?.backend === entry.backend &&
          prepare.lighter.model === entry.model
        ? "lighter"
        : null;
  const deviceOf = (marker: RecommendationKind): InferenceDevice => {
    const model = marker === "lighter" ? prepare?.lighter : prepare?.primary;
    return model?.device ?? "Cpu";
  };
  // 内存或缓存卷空间不足、没有可推荐先准备的模型时，原因在工具栏下方就地说明。
  const blocked =
    advice && !advice.primary && advice.blockers.length > 0
      ? advice.blockers
      : null;

  function renderEmptyState(): ReactElement {
    if (search) {
      return (
        <AppState
          kind="search"
          title={<Trans>没有匹配的模型</Trans>}
          actions={
            <Button variant="outline" onClick={() => setQuery("")}>
              <Trans comment="重置搜索关键词">清除搜索</Trans>
            </Button>
          }
        />
      );
    }
    if (isAnalysis) {
      return <AppState kind="empty" title={<Trans>暂无文本分析模型</Trans>} />;
    }
    return (
      <AppState
        kind="empty"
        title={<Trans>本构建没有编译进任何模型</Trans>}
        description={
          <Trans>模型目录由应用构建决定；重新构建时选择需要的声音引擎。</Trans>
        }
      />
    );
  }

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
      // 已就绪的模型文件可能已移除，重新盘点后才能补齐资源。
      await resources.refresh();
    } finally {
      setVerifying(null);
    }
  };

  return (
    <PageShell
      active="models"
      fill
      title={t({ comment: "应用级共享模型资源页面标题", message: "模型中心" })}
      description={t({ message: "准备制作所需的模型，声音和工程保持独立。" })}
      navigation={
        isTauri() ? (
          <Tabs
            value={category}
            onValueChange={(value) => {
              const next = String(value);
              setTab(next);
              if (isAnalysis || next === "analysis") setQuery("");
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
              <TabsTrigger value="analysis">
                <Trans>文本分析</Trans>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        ) : undefined
      }
      actions={
        <>
          {!isAnalysis && (
            <Button
              variant="outline"
              data-settings-opener="speech"
              onClick={(event) => openSettings("speech", event.currentTarget)}
            >
              <AudioWaveformIcon data-icon="inline-start" />
              <Trans comment="打开朗读设置：默认旁白与自动选择顺序">
                朗读设置
              </Trans>
            </Button>
          )}
          <Button
            variant="outline"
            data-settings-opener="model-storage"
            onClick={(event) => openSettings("storage", event.currentTarget)}
          >
            <FolderIcon data-icon="inline-start" />
            <Trans comment="打开应用资源存储偏好">存储设置</Trans>
          </Button>
        </>
      }
    >
      <ListPage>
        {isTauri() && category === "speech" && <CudaRuntimeControl />}
        {isTauri() && (
          <ListToolbar
            leading={
              <SearchInput
                className="w-64 max-w-full"
                aria-label={t({
                  comment: "按名称或用途筛选模型",
                  message: "搜索模型",
                })}
                placeholder={t({ message: "名称或模型用途…" })}
                value={query}
                disabled={
                  isDesign
                    ? studio.loadError && !studio.hasCatalog
                    : resources.error !== null && !resources.hasSnapshot
                }
                onValueChange={setQuery}
              />
            }
            trailing={
              <>
                {!isDesign && resources.loading && resources.hasSnapshot && (
                  <ListRefreshing label={loadingLabel} />
                )}
                {isDesign && studio.refreshing && (
                  <ListRefreshing label={t`正在读取音色设计引擎…`} />
                )}
                <ListViewToggle value={view} onChange={setView} />
              </>
            }
          />
        )}
        {category === "speech" && blocked && (
          <p
            role="status"
            data-slot="model-recommendation-blocked"
            className="text-xs leading-5 text-muted-foreground"
          >
            <Trans comment="没有可推荐先准备的朗读模型时的说明">
              暂时没有可推荐先准备的朗读模型：
            </Trans>{" "}
            <ModelRecommendationBlockers blockers={blocked} />
          </p>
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
        ) : isDesign ? (
          <DesignResources
            studio={studio}
            query={query}
            view={view}
            onClearSearch={() => setQuery("")}
          />
        ) : (
          <>
            {resources.error && resources.hasSnapshot && (
              <ListRefreshError message={errorTitle} action={retry} />
            )}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <ListResults
                loadingLabel={initialLoading ? loadingLabel : undefined}
              >
                {resources.error && !resources.hasSnapshot ? (
                  <AppState kind="error" title={errorTitle} actions={retry} />
                ) : !initialLoading && !visible.length ? (
                  renderEmptyState()
                ) : view === "cards" ? (
                  <ListCards scrollKey={pagination.page}>
                    {initialLoading && <ListCardSkeletons status />}
                    {pagination.slice(visible).map((entry) => {
                      const id = modelId(entry);
                      const open = () =>
                        void navigate({ search: { model: id } });
                      const marker = markerOf(entry);
                      const meta = [
                        marker ? reasonOf(marker, deviceOf(marker)) : null,
                        entry.capabilities.preset &&
                          `${entry.voices} ${t({
                            comment: "模型预置音色数量的单位词",
                            message: "个音色",
                          })}`,
                        listTransferLabel(entry.resource, t),
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <ListCard
                          key={id}
                          icon={<ModelLogo backend={entry.backend} />}
                          title={entry.name}
                          description={<CapabilityBadges entry={entry} />}
                          // 标题行只放名称与资源状态：推荐标记放进标题行会把名称挤成两行。
                          meta={
                            <>
                              {marker ? (
                                <RecommendationBadge kind={marker} />
                              ) : null}
                              {meta ? (
                                <>
                                  {marker ? " · " : null}
                                  {meta}
                                </>
                              ) : null}
                            </>
                          }
                          status={
                            <ResourceStateBadge resource={entry.resource} />
                          }
                          progress={listProgress(entry.resource)}
                          openLabel={entry.name}
                          onOpen={open}
                        />
                      );
                    })}
                  </ListCards>
                ) : (
                  <ListTable label={listLabel} scrollKey={pagination.page}>
                    <TableHeader sticky>
                      <TableRow>
                        <TableHead width="full">
                          <Trans comment="模型列表的名称列">模型名称</Trans>
                        </TableHead>
                        <TableHead
                          truncate="lg"
                          className="hidden @min-[640px]:table-cell"
                        >
                          <Trans comment="模型列表的能力列">能力</Trans>
                        </TableHead>
                        {!isAnalysis && (
                          <TableHead
                            width="time"
                            alignText="end"
                            className="hidden @min-[520px]:table-cell"
                          >
                            <Trans comment="模型列表的预置音色数量列">
                              音色
                            </Trans>
                          </TableHead>
                        )}
                        <TableHead truncate="md">
                          <Trans comment="模型资源状态列">资源状态</Trans>
                        </TableHead>
                        <TableHead width="icon">
                          <span className="sr-only">
                            <Trans comment="模型行末尾的详情列">详情</Trans>
                          </span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {initialLoading && (
                        <ListSkeletonRows>
                          <TableCell>
                            <div className="flex items-center gap-2.5">
                              <Skeleton className="size-6 shrink-0" />
                              <Skeleton className="h-4 w-28 max-w-full" />
                            </div>
                          </TableCell>
                          <TableCell
                            truncate="lg"
                            className="hidden @min-[640px]:table-cell"
                          >
                            <Skeleton className="h-3 w-24" />
                          </TableCell>
                          {!isAnalysis && (
                            <TableCell
                              width="time"
                              className="hidden @min-[520px]:table-cell"
                            >
                              <Skeleton className="ml-auto h-3 w-6" />
                            </TableCell>
                          )}
                          <TableCell truncate="md">
                            <Skeleton className="h-4 w-14" />
                          </TableCell>
                          <TableCell width="icon" />
                        </ListSkeletonRows>
                      )}
                      {pagination.slice(visible).map((entry) => {
                        const id = modelId(entry);
                        const open = () =>
                          void navigate({ search: { model: id } });
                        const marker = markerOf(entry);
                        return (
                          <TableRow
                            key={id}
                            interactive
                            progress={listProgress(entry.resource)}
                            onClick={(event) => openFromRow(event, open)}
                          >
                            <TableCell>
                              <div className="flex min-w-0 items-center gap-2">
                                <PlainButton
                                  type="button"
                                  aria-label={entry.name}
                                  aria-haspopup="dialog"
                                  onClick={open}
                                  className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <ModelLogo
                                    backend={entry.backend}
                                    size="sm"
                                  />
                                  <span className="min-w-0 truncate text-sm font-medium">
                                    {entry.name}
                                  </span>
                                </PlainButton>
                                {marker ? (
                                  <RecommendationBadge kind={marker} />
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell
                              tone="muted"
                              truncate="lg"
                              className="hidden @min-[640px]:table-cell"
                            >
                              <CapabilityBadges entry={entry} />
                            </TableCell>
                            {!isAnalysis && (
                              <TableCell
                                tone="muted"
                                numeric
                                alignText="end"
                                className="hidden @min-[520px]:table-cell"
                              >
                                {entry.capabilities.preset ? entry.voices : "—"}
                              </TableCell>
                            )}
                            <TableCell truncate="md">
                              <div className="flex flex-col items-start gap-1">
                                <ResourceStateBadge resource={entry.resource} />
                                {marker ? (
                                  <span className="text-xs text-muted-foreground">
                                    {reasonOf(marker, deviceOf(marker))}
                                  </span>
                                ) : null}
                                <ListTransferText
                                  state={entry.resource}
                                  className="text-xs text-muted-foreground tabular-nums"
                                />
                              </div>
                            </TableCell>
                            <TableCell width="icon" tone="muted">
                              <ChevronRightIcon
                                aria-hidden="true"
                                className="size-4"
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </ListTable>
                )}
              </ListResults>

              {visible.length > 0 && (
                <ListPagination
                  label={listLabel}
                  total={visible.length}
                  page={pagination.page}
                  pageCount={pagination.pageCount}
                  pageSize={pagination.pageSize}
                  onPageChange={pagination.setPage}
                  onPageSizeChange={pagination.setPageSize}
                />
              )}

              <Dialog
                open={!!selected}
                onOpenChange={(open) => {
                  if (!open) {
                    setActionIssue(null);
                    setTab(category);
                    void navigate({ search: {} });
                  }
                }}
              >
                <DialogContent
                  padding="none"
                  className="flex flex-col overflow-hidden sm:max-w-lg"
                >
                  {selected && (
                    <>
                      <DetailHero
                        icon={
                          <ModelLogo backend={selected.backend} size="lg" />
                        }
                        title={selected.name}
                        description={`${selected.backend}/${selected.model || "—"}`}
                        meta={
                          <>
                            <ResourceStateBadge resource={selected.resource} />
                            {selected.capabilities.preset && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="text-muted-foreground/60"
                                >
                                  ·
                                </span>
                                <span>
                                  {`${selected.voices} ${t({
                                    comment: "模型预置音色数量的单位词",
                                    message: "个音色",
                                  })}`}
                                </span>
                              </>
                            )}
                            {(isAnalysis ||
                              selected.capabilities.preset ||
                              selected.capabilities.reference_cloning ||
                              selected.capabilities.style) && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="text-muted-foreground/60"
                                >
                                  ·
                                </span>
                                <CapabilityBadges entry={selected} />
                              </>
                            )}
                          </>
                        }
                      />
                      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
                        {actionIssue?.modelId === modelId(selected) &&
                          !preparing && (
                            <p
                              role="alert"
                              className="text-sm text-destructive"
                            >
                              {actionIssue.message}
                            </p>
                          )}
                        {/* 状态层（最优先）：进行中的传输/准备单独成卡片，其余状态由头部徽章表达。 */}
                        {["Downloading", "Preparing", "Paused"].includes(
                          variantOf(selected.resource),
                        ) && (
                          <div className="rounded-xl bg-muted/40 p-4">
                            <ResourceProgressPanel
                              resource={selected.resource}
                            />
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
                              <Trans>
                                当前构建未包含此模型可用的计算设备。
                              </Trans>
                            ) : (
                              <Trans>本机没有此模型可用的计算设备。</Trans>
                            )}
                          </p>
                        )}
                        {/* 参考层：属性直接排布，分组图标与主次分级提供层次。 */}
                        <ModelProperties entry={selected} />
                        {(isAnalysis ||
                          variantOf(selected.resource) !== "Ready") && (
                          <p className="text-xs leading-5 text-muted-foreground">
                            {isAnalysis ? (
                              <Trans>
                                在本地分析中文段落的情绪。在「本书音频设置」中开启「自动朗读风格」，让支持的预置音色按情绪朗读旁白和台词。分析角色归属时，大语言模型也可按需查询情绪。
                              </Trans>
                            ) : (
                              <Trans>
                                准备模型不会更改工程的模型选择，也不会替换角色音色。
                              </Trans>
                            )}
                          </p>
                        )}
                      </div>
                      <DialogFooter>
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
          </>
        )}
      </ListPage>

      <Dialog
        open={!!preparing}
        onOpenChange={(open) => {
          if (!open) {
            setPreparing(null);
          }
        }}
      >
        <DialogContent padding="none" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <Trans comment="模型下载前的确认对话框标题">准备模型资源</Trans>
            </DialogTitle>
            <DialogDescription className="wrap-break-word">
              {preparing
                ? `${preparing.name}（${preparing.backend}/${preparing.model}）`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
            {preparing && actionIssue?.modelId === modelId(preparing) && (
              <p role="alert" className="text-sm text-destructive">
                {actionIssue.message}
              </p>
            )}
            <dl className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5 text-sm">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">
                  <Trans comment="该模型尚需下载的体积">待下载体积</Trans>
                </dt>
                <dd className="font-medium tabular-nums">
                  {storage ? formatBytes(storage.download_bytes) : "—"}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">
                  <Trans comment="资源准备确认中的保守空间估算">
                    峰值额外空间
                  </Trans>
                </dt>
                <dd className="tabular-nums">
                  {storage ? formatBytes(storage.peak_additional_bytes) : "—"}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">
                  <Trans comment="存储位置所在磁盘的可用空间">可用空间</Trans>
                </dt>
                <dd
                  className={
                    prepareSpaceShort
                      ? "font-medium text-destructive tabular-nums"
                      : "tabular-nums"
                  }
                >
                  {storage ? formatBytes(storage.available_bytes) : "—"}
                </dd>
              </div>
              <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                <dt className="text-xs text-muted-foreground">
                  <Trans comment="下载缓存所在目录">存储位置</Trans>
                </dt>
                <dd className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                    title={storage?.cache_dir}
                  >
                    {storage?.cache_dir ?? "—"}
                  </span>
                  <OpenModelCacheButton variant="ghost" />
                </dd>
              </div>
            </dl>
            <p className="text-xs leading-5 text-muted-foreground">
              <Trans>
                将复用已校验的缓存，下载缺少的资源，完整校验后才会就绪。
              </Trans>
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              className="text-muted-foreground hover:text-foreground sm:mr-auto"
              onClick={() => {
                setPreparing(null);
                openSettings("storage");
              }}
            >
              <Trans comment="打开应用资源存储偏好">存储设置</Trans>
            </Button>
            <DialogClose render={<Button variant="outline" />}>
              <Trans comment="关闭资源准备确认，不发起下载">取消</Trans>
            </DialogClose>
            <Button
              disabled={
                !preparing ||
                busy === modelId(preparing) ||
                !storage ||
                prepareSpaceShort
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
          variant="ghost"
          className="text-muted-foreground hover:text-foreground sm:mr-auto"
          disabled={busy}
          onClick={() => void onCancel()}
        >
          <SquareIcon data-icon="inline-start" />
          <Trans comment="取消任务，已下载的缓存仍保留">取消下载</Trans>
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void onPause()}
        >
          <PauseIcon data-icon="inline-start" />
          <Trans comment="停止网络请求，保存断点和任务">暂停下载</Trans>
        </Button>
      </>
    );
  }
  if (variant === "Paused") {
    return (
      <>
        <Button
          variant="ghost"
          className="text-muted-foreground hover:text-foreground sm:mr-auto"
          disabled={busy}
          onClick={() => void onCancel()}
        >
          <Trans comment="移除暂停任务记录，保留共享缓存">取消下载</Trans>
        </Button>
        <Button disabled={busy} onClick={onResume}>
          <PlayIcon data-icon="inline-start" />
          {typeof entry.resource !== "string" && entry.resource.Interrupted ? (
            <Trans comment="重新确认中断的模型准备计划">继续准备</Trans>
          ) : (
            <Trans comment="从保存的下载断点恢复任务">继续下载</Trans>
          )}
        </Button>
      </>
    );
  }
  if (variant === "Ready") {
    const hasPreset = entry.capabilities.preset;
    const hasClone = entry.capabilities.reference_cloning;
    const hasPrimaryAction = hasPreset || hasClone;
    return (
      <>
        <Button
          variant={hasPrimaryAction ? "ghost" : "outline"}
          className={
            hasPrimaryAction
              ? "text-muted-foreground hover:text-foreground sm:mr-auto"
              : undefined
          }
          disabled={verifying || entry.available_devices.length === 0}
          onClick={onVerify}
        >
          {verifying ? (
            <Trans comment="加载验证进行中">正在验证…</Trans>
          ) : (
            <Trans comment="加载一次模型以验证可用，随后释放">验证可用性</Trans>
          )}
        </Button>
        {hasClone && (
          <Link
            to="/voices/new"
            search={{ model: modelId(entry) }}
            className={buttonVariants({
              variant: hasPreset ? "outline" : "default",
            })}
          >
            <Trans comment="用该模型进入音色创建">创建音色</Trans>
          </Link>
        )}
        {hasPreset && (
          <Link
            to="/voices"
            search={{ model: modelId(entry), library: "preset" }}
            className={buttonVariants({ variant: "default" })}
          >
            <Trans comment="查看该模型随附的声音">浏览预置音色</Trans>
          </Link>
        )}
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
    <>
      {entry.capabilities.reference_cloning && (
        <Link
          to="/voices/new"
          search={{ model: modelId(entry) }}
          className={buttonVariants({ variant: "outline" })}
        >
          <Trans comment="用该模型进入音色创建">创建音色</Trans>
        </Link>
      )}
      <Button disabled={busy} onClick={onPrepare}>
        {isRetry ? (
          <RotateCcwIcon data-icon="inline-start" />
        ) : (
          <DownloadIcon data-icon="inline-start" />
        )}
        {label}
      </Button>
    </>
  );
}

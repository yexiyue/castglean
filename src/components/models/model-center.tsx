import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { type ReactElement, useState } from "react";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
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
import { ModelInventoryRefresh } from "@/components/models/model-inventory-progress";
import { ModelLogo } from "@/components/models/model-logo";
import { ModelPreparationDialog } from "@/components/models/model-preparation-dialog";
import { ModelProperties } from "@/components/models/model-properties";
import {
  ModelFailureNotice,
  ResourceProgressPanel,
  ResourceStatus,
} from "@/components/models/model-resource-feedback";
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
  DialogBody,
  DialogContent,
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
import type { InferenceDevice } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { useDesktopSession, useWorkspaceState } from "@/lib/desktop-session";
import type { ModelEntry } from "@/lib/models";
import {
  analysisCapability,
  failureKind,
  findModel,
  modelCategory,
  modelId,
  variantOf,
} from "@/lib/models";

type ModelEntryProps = { entry: ModelEntry };

/** 模型能力：一行以间隔点分隔的次要文字，字号与颜色随所在容器。 */
function CapabilityBadges({ entry }: ModelEntryProps): ReactElement | null {
  const { t, i18n } = useLingui();
  if (modelCategory(entry) === "analysis")
    return <span>{i18n._(analysisCapability(entry))}</span>;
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
  const { t, i18n } = useLingui();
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
  const [preparing, setPreparing] = useState<ModelEntry | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionIssue, setActionIssue] = useState<{
    modelId: string;
    message: string;
  } | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);

  function requestPreparation(entry: ModelEntry) {
    setActionIssue(null);
    setPreparing(entry);
  }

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
  const search = query.trim().toLocaleLowerCase();
  const visible = entries.filter(
    (entry) =>
      modelCategory(entry) === category &&
      `${entry.name} ${entry.backend} ${entry.model} ${isAnalysis ? i18n._(analysisCapability(entry)) : ""}`
        .toLocaleLowerCase()
        .includes(search),
  );
  const listLabel = isAnalysis
    ? t`分析模型`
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
  const reasonOf = useRecommendationReason(advice?.reason);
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
      return <AppState kind="empty" title={<Trans>暂无分析模型</Trans>} />;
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
                <Trans>分析模型</Trans>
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
            variant="ghost"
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
                {!isDesign && resources.loading && (
                  <ModelInventoryRefresh label={loadingLabel} />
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
              <ListResults busy={initialLoading}>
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
                          entry.voices > 0 &&
                          `${entry.voices} ${t({
                            comment: "模型预置音色数量的单位词",
                            message: "个音色",
                          })}`,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <ListCard
                          key={id}
                          icon={<ModelLogo backend={entry.backend} />}
                          title={entry.name}
                          description={<CapabilityBadges entry={entry} />}
                          meta={
                            (marker || meta) && (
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
                            )
                          }
                          footer={
                            <ResourceStatus
                              layout="card"
                              resource={entry.resource}
                              name={entry.name}
                            />
                          }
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
                        <TableHead
                          className={
                            isAnalysis
                              ? "w-[56%] @min-[640px]:w-[36%]"
                              : "w-[54%] @min-[520px]:w-[42%] @min-[640px]:w-[32%]"
                          }
                        >
                          <Trans comment="模型列表的名称列">模型名称</Trans>
                        </TableHead>
                        <TableHead
                          className={
                            isAnalysis
                              ? "hidden @min-[640px]:table-cell @min-[640px]:w-[34%]"
                              : "hidden @min-[640px]:table-cell @min-[640px]:w-[28%]"
                          }
                        >
                          <Trans comment="模型列表的能力列">能力</Trans>
                        </TableHead>
                        {!isAnalysis && (
                          <TableHead
                            alignText="end"
                            className="hidden @min-[520px]:table-cell @min-[520px]:w-[18%] @min-[640px]:w-[12%]"
                          >
                            <Trans comment="模型列表的预置音色数量列">
                              音色
                            </Trans>
                          </TableHead>
                        )}
                        <TableHead
                          className={
                            isAnalysis
                              ? "w-[44%] @min-[640px]:w-[30%]"
                              : "w-[46%] @min-[520px]:w-[40%] @min-[640px]:w-[28%]"
                          }
                        >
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
                          <TableCell className="hidden @min-[640px]:table-cell">
                            <Skeleton className="h-3 w-24" />
                          </TableCell>
                          {!isAnalysis && (
                            <TableCell className="hidden @min-[520px]:table-cell">
                              <Skeleton className="ml-auto h-3 w-6" />
                            </TableCell>
                          )}
                          <TableCell>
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
                              className="hidden truncate @min-[640px]:table-cell"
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
                                {entry.capabilities.preset && entry.voices > 0
                                  ? entry.voices
                                  : "—"}
                              </TableCell>
                            )}
                            <TableCell>
                              <div className="flex min-w-36 flex-col items-start gap-1">
                                <ResourceStatus
                                  resource={entry.resource}
                                  name={entry.name}
                                />
                                {marker ? (
                                  <span className="text-xs text-muted-foreground">
                                    {reasonOf(marker, deviceOf(marker))}
                                  </span>
                                ) : null}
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
                <DialogContent className="sm:max-w-lg">
                  {selected && (
                    <>
                      <DialogHeader>
                        <DialogTitle>{selected.name}</DialogTitle>
                      </DialogHeader>
                      <DialogBody>
                        {actionIssue?.modelId === modelId(selected) &&
                          !preparing && (
                            <p
                              role="alert"
                              className="text-sm text-destructive"
                            >
                              {actionIssue.message}
                            </p>
                          )}
                        <ResourceProgressPanel resource={selected.resource} />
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
                        <ModelProperties entry={selected} />
                        {selected.backend === "voice-analysis" && (
                          <p className="text-xs leading-5 text-muted-foreground">
                            {selected.model === "speaker-ecapa" ||
                            selected.model === "speaker-centers" ? (
                              <Trans>
                                分别下载 ECAPA-TDNN 和 AISHELL-3
                                后，在音色库选择录音并点击「分析音色」。与普通话真人样例比较年轻感和成熟感，仅用于辅助选角。
                              </Trans>
                            ) : (
                              <Trans>
                                准备后，在音色库选择录音并点击「分析音色」。结果仅供筛选，置信度不足时留空。
                              </Trans>
                            )}
                          </p>
                        )}
                        {selected.backend === "emotion" && (
                          <p className="text-xs leading-5 text-muted-foreground">
                            <Trans>
                              在「本书音频设置」中开启「自动朗读风格」，让支持的预置音色按情绪朗读旁白和台词。分析角色归属时，大语言模型也可按需查询情绪。
                            </Trans>
                          </p>
                        )}
                        {selected.backend === "asr" && (
                          <p className="text-xs leading-5 text-muted-foreground">
                            <Trans>
                              准备后，在「创建音色 → 参考录音」选择参考音频时自动识别文本，也可随时手动触发识别。
                            </Trans>
                          </p>
                        )}
                      </DialogBody>
                      <DialogFooter>
                        <PrepareActions
                          entry={selected}
                          busy={busy === modelId(selected)}
                          verifying={verifying === modelId(selected)}
                          onPrepare={() => requestPreparation(selected)}
                          onPause={() => stopPrepare(selected, "pause")}
                          onResume={() => requestPreparation(selected)}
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

      {preparing && (
        <ModelPreparationDialog
          model={preparing}
          onClose={() => setPreparing(null)}
          onStarted={(outcome) => {
            setPreparing(null);
            if (outcome === "AlreadyReady") void resources.refresh();
          }}
        />
      )}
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

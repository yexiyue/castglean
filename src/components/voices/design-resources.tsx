import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { Property } from "@/components/detail-properties";
import { Disclosure } from "@/components/disclosure";
import { ChevronRightIcon } from "@/components/icons";
import { ModelLogo } from "@/components/models/model-logo";
import { ModelPreparationDialog } from "@/components/models/model-preparation-dialog";
import { ModelTechnicalDetails } from "@/components/models/model-properties";
import { ModelRemovalAction } from "@/components/models/model-removal";
import {
  ModelFailureNotice,
  ResourceProgressPanel,
  ResourceStatus,
} from "@/components/models/model-resource-feedback";
import {
  PrepareActions,
  usePreparationControls,
} from "@/components/models/prepare-actions";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import {
  ListCard,
  ListCardSkeletons,
  ListCards,
  ListPagination,
  ListRefreshError,
  ListRefreshing,
  ListResults,
  ListSkeletonRows,
  ListTable,
  type ListView,
  openFromRow,
} from "@/components/resource-list";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useListPagination } from "@/hooks/use-list-pagination";
import { useModelResources } from "@/hooks/use-model-resources";
import type { ResourceState } from "@/lib/bindings";
import { useDesktopSession } from "@/lib/desktop-session";
import {
  type DesignEngineEntry,
  designEngine,
  designEngines,
  failureKind,
  formatBytes,
  hasPreparationFeedback,
  modelId,
  synthesisDeviceLabel,
} from "@/lib/models";

function EngineProperties({
  engine,
  resource,
}: {
  engine: DesignEngineEntry;
  resource: ResourceState;
}) {
  const { t } = useLingui();
  return (
    <>
      <dl className="flex flex-col gap-2">
        {!hasPreparationFeedback(resource) && (
          <Property label={<Trans>资源状态</Trans>}>
            <ResourceStateBadge resource={resource} />
          </Property>
        )}
        <Property label={<Trans>本机可用</Trans>}>
          {engine.devices.map(synthesisDeviceLabel).join(" · ") ||
            t({ message: "本机没有可用设备" })}
        </Property>
        {!engine.ready && !hasPreparationFeedback(resource) && (
          <Property label={<Trans>待下载体积</Trans>}>
            <span className="tabular-nums">
              {formatBytes(engine.missing_bytes)}
            </span>
          </Property>
        )}
      </dl>
      <Disclosure title={<Trans>输入限制</Trans>} className="border-t pt-2">
        <dl className="mt-2 flex flex-col gap-2">
          <Property label={<Trans>试听文本上限</Trans>}>
            <span className="tabular-nums">{engine.text_max_chars}</span>
          </Property>
          <Property secondary label={<Trans>声音描述上限（字节）</Trans>}>
            <span className="tabular-nums">{engine.description_max_bytes}</span>
          </Property>
          {engine.description_max_chars != null && (
            <Property secondary label={<Trans>声音描述上限（字符）</Trans>}>
              <span className="tabular-nums">
                {engine.description_max_chars}
              </span>
            </Property>
          )}
        </dl>
      </Disclosure>
    </>
  );
}

export function DesignResources({
  selectedModel,
  onCloseModel,
  query = "",
  view = "table",
  embedded = false,
  onClearSearch,
}: {
  selectedModel?: string;
  onCloseModel?: () => void;
  query?: string;
  view?: ListView;
  /**
   * 内嵌在文字设计表单里（所选引擎未就绪时）：保留带名称的区域，表格按内容
   * 撑高并随页面滚动，不分页，也没有卡片视图。
   */
  embedded?: boolean;
  onClearSearch?: () => void;
}) {
  const { t } = useLingui();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const resources = useModelResources("all");
  const { openSettings } = useDesktopSession();
  const { busy, actionIssue, setActionIssue, stopPrepare } =
    usePreparationControls();
  const [confirming, setConfirming] = useState(false);
  const loading = resources.loading && !resources.hasSnapshot;
  const engines = designEngines(resources.entries).filter((engine) =>
    `${engine.name} ${engine.technical_spec ?? ""} ${engine.id}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const label = t({
    comment: "音色设计引擎列表与分页导航的名称",
    message: "音色设计引擎",
  });
  const pagination = useListPagination({
    scope: "models",
    total: engines.length,
    resetKey: query.trim(),
  });
  const loadingLabel = t`正在读取音色设计引擎…`;
  const errorTitle = t`模型目录读取失败`;
  const retry = (
    <Button variant="outline" onClick={() => void resources.refresh()}>
      <Trans comment="重新读取设计引擎目录">重试</Trans>
    </Button>
  );
  const selected = resources.entries.find(
    (entry) =>
      entry.purpose === "design" &&
      entry.model === (selectedModel ?? selectedId),
  );
  const engine = selected && designEngine(selected);
  const failure = selected && failureKind(selected.resource);
  const openEngine = (entry: DesignEngineEntry) => {
    setActionIssue(null);
    setSelectedId(entry.id);
  };
  const prepare = () => {
    setActionIssue(null);
    setConfirming(true);
  };
  const close = () => {
    setSelectedId(null);
    setConfirming(false);
    if (selectedModel) onCloseModel?.();
  };
  const content = (
    <>
      {!isTauri() ? (
        <AppState
          kind="unavailable"
          title={<Trans>音色设计需要桌面应用</Trans>}
        />
      ) : resources.error && !resources.hasSnapshot ? (
        <AppState kind="error" title={errorTitle} actions={retry} />
      ) : !loading && !engines.length ? (
        query.trim() ? (
          <AppState
            kind="search"
            title={<Trans>没有匹配的模型</Trans>}
            actions={
              onClearSearch && (
                <Button variant="outline" onClick={onClearSearch}>
                  <Trans comment="重置搜索关键词">清除搜索</Trans>
                </Button>
              )
            }
          />
        ) : (
          <AppState
            title={<Trans>暂无音色设计引擎</Trans>}
            description={<Trans>此版本未提供音色设计模型。</Trans>}
          />
        )
      ) : !embedded && view === "cards" ? (
        <ListCards scrollKey={pagination.page}>
          {loading && <ListCardSkeletons status />}
          {pagination.slice(engines).map((engine) => {
            const resource = engine.resource;
            return (
              <ListCard
                key={engine.id}
                icon={<ModelLogo backend={engine.id} />}
                title={engine.name}
                description={
                  engine.devices.map(synthesisDeviceLabel).join(" · ") ||
                  t({ message: "本机没有可用设备" })
                }
                footer={
                  <ResourceStatus
                    layout="card"
                    resource={resource}
                    name={engine.name}
                  />
                }
                openLabel={engine.name}
                onOpen={() => openEngine(engine)}
              />
            );
          })}
        </ListCards>
      ) : (
        <ListTable
          label={embedded ? undefined : label}
          scrollKey={pagination.page}
          fill={!embedded}
        >
          <TableHeader sticky>
            <TableRow>
              <TableHead className="w-[54%] @min-[520px]:w-[36%]">
                <Trans comment="设计引擎列表的名称列">引擎</Trans>
              </TableHead>
              <TableHead className="hidden @min-[520px]:table-cell @min-[520px]:w-[30%]">
                <Trans comment="设计引擎可用的计算设备列">设备</Trans>
              </TableHead>
              <TableHead className="w-[46%] @min-[520px]:w-[34%]">
                <Trans comment="模型资源状态列">资源状态</Trans>
              </TableHead>
              <TableHead width="icon">
                <span className="sr-only">
                  <Trans comment="设计引擎行末尾的详情列">详情</Trans>
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && (
              <ListSkeletonRows compact={embedded}>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    <Skeleton className="size-6 shrink-0" />
                    <Skeleton className="h-4 w-28 max-w-full" />
                  </div>
                </TableCell>
                <TableCell className="hidden @min-[520px]:table-cell">
                  <Skeleton className="h-3 w-16" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-14" />
                </TableCell>
                <TableCell width="icon" />
              </ListSkeletonRows>
            )}
            {(embedded ? engines : pagination.slice(engines)).map((engine) => {
              const resource = engine.resource;
              return (
                <TableRow
                  key={engine.id}
                  interactive
                  onClick={(event) =>
                    openFromRow(event, () => openEngine(engine))
                  }
                >
                  <TableCell>
                    <PlainButton
                      type="button"
                      aria-label={engine.name}
                      aria-haspopup="dialog"
                      onClick={() => openEngine(engine)}
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ModelLogo backend={engine.id} size="sm" />
                      <span className="min-w-0 truncate text-sm font-medium">
                        {engine.name}
                      </span>
                    </PlainButton>
                  </TableCell>
                  <TableCell
                    tone="muted"
                    className="hidden truncate @min-[520px]:table-cell"
                  >
                    {engine.devices.map(synthesisDeviceLabel).join(" · ") ||
                      t({ message: "本机没有可用设备" })}
                  </TableCell>
                  <TableCell>
                    <ResourceStatus resource={resource} name={engine.name} />
                  </TableCell>
                  <TableCell width="icon" tone="muted">
                    <ChevronRightIcon aria-hidden="true" className="size-4" />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </ListTable>
      )}
      {!embedded && engines.length > 0 && (
        <ListPagination
          label={label}
          total={engines.length}
          page={pagination.page}
          pageCount={pagination.pageCount}
          pageSize={pagination.pageSize}
          onPageChange={pagination.setPage}
          onPageSizeChange={pagination.setPageSize}
        />
      )}
    </>
  );
  const results = (
    <>
      {embedded && resources.loading && resources.hasSnapshot && (
        <ListRefreshing label={loadingLabel} />
      )}
      {resources.error && resources.hasSnapshot && (
        <ListRefreshError message={errorTitle} action={retry} />
      )}
      <ListResults
        scroll={!embedded}
        loadingLabel={loading ? loadingLabel : undefined}
      >
        {content}
      </ListResults>
    </>
  );
  return (
    <>
      {embedded ? (
        // 嵌在随页面滚动的表单里：区域保留名称供读屏与回归定位，不占满剩余高度。
        <section aria-label={label} className="flex min-w-0 flex-col">
          {results}
        </section>
      ) : (
        results
      )}

      {selected && engine && (
        <>
          <Dialog open onOpenChange={(open) => !open && close()}>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{engine.name}</DialogTitle>
              </DialogHeader>
              <DialogBody>
                {actionIssue?.modelId === modelId(selected) && (
                  <p role="alert" className="text-sm text-destructive">
                    {actionIssue.message}
                  </p>
                )}
                <ResourceProgressPanel resource={selected.resource} />
                {failure && (
                  <ModelFailureNotice
                    failure={failure}
                    onOpenSettings={openSettings}
                  />
                )}
                <EngineProperties
                  engine={engine}
                  resource={selected.resource}
                />
                <ModelTechnicalDetails entry={selected} />
                {!engine.ready && (
                  <p className="text-xs leading-5 text-muted-foreground">
                    <Trans>准备资源不影响已保存的音色和工程。</Trans>
                  </p>
                )}
              </DialogBody>
              <DialogFooter>
                <ModelRemovalAction
                  key={modelId(selected)}
                  entry={selected}
                  busy={busy === modelId(selected)}
                  refresh={resources.refresh}
                />
                {!engine.ready && (
                  <PrepareActions
                    entry={selected}
                    busy={busy === modelId(selected)}
                    onPrepare={prepare}
                    onResume={prepare}
                    onPause={() => stopPrepare(selected, "pause")}
                    onCancel={() => stopPrepare(selected, "cancel")}
                  />
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
          {confirming && (
            <ModelPreparationDialog
              model={selected}
              onClose={() => setConfirming(false)}
              onStarted={(outcome) => {
                setConfirming(false);
                if (outcome === "AlreadyReady") void resources.refresh();
              }}
            />
          )}
        </>
      )}
    </>
  );
}

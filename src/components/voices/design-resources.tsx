import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { Property } from "@/components/detail-properties";
import { Disclosure } from "@/components/disclosure";
import { ChevronRightIcon } from "@/components/icons";
import { ModelLogo } from "@/components/models/model-logo";
import {
  ModelFailureNotice,
  ResourceProgressPanel,
  ResourceStatus,
} from "@/components/models/model-resource-feedback";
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
  DialogClose,
  DialogContent,
  DialogDescription,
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
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  commands,
  type DesignEngineEntry,
  type ResourceState,
  type StorageStatus,
} from "@/lib/bindings";
import {
  failureKind,
  formatBytes,
  resourceProgress,
  synthesisDeviceLabel,
} from "@/lib/models";
import { StudioJobs } from "./studio-jobs";

function preparationScope(engineId: string): string {
  return JSON.stringify(["design-engine-resource", engineId]);
}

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
        {!resourceProgress(resource) && (
          <Property label={<Trans>资源状态</Trans>}>
            <ResourceStateBadge resource={resource} />
          </Property>
        )}
        <Property label={<Trans>本机可用</Trans>}>
          {engine.devices.map(synthesisDeviceLabel).join(" · ") ||
            t({ message: "本机没有可用设备" })}
        </Property>
        {!engine.ready && !resourceProgress(resource) && (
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
  studio,
  query = "",
  view = "table",
  embedded = false,
  onClearSearch,
}: {
  studio: VoiceStudio;
  query?: string;
  view?: ListView;
  /**
   * 内嵌在创建音色表单里（所选引擎未就绪时）：保留带名称的区域，表格按内容
   * 撑高并随页面滚动，不分页，也没有卡片视图。
   */
  embedded?: boolean;
  onClearSearch?: () => void;
}) {
  const { t } = useLingui();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{
    engine: DesignEngineEntry;
    storage: StorageStatus;
  } | null>(null);
  const engines = studio.engines.filter((engine) =>
    `${engine.name} ${engine.id}`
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
  const errorTitle = t`无法读取声音工作室状态`;
  const retry = (
    <Button variant="outline" onClick={studio.retryLoad}>
      <Trans comment="重新读取设计引擎目录">重试</Trans>
    </Button>
  );
  const preparationOf = (engine: DesignEngineEntry) =>
    [...studio.jobs]
      .reverse()
      .find(
        (job) =>
          job.request.kind === "prepare_design" &&
          job.request.engine === engine.id &&
          ["Queued", "Running", "Cancelling"].includes(job.state),
      );
  const selected = engines.find((engine) => engine.id === selectedId);
  const openEngine = (engine: DesignEngineEntry) => setSelectedId(engine.id);
  const content = (
    <>
      {!studio.desktop ? (
        <AppState
          kind="unavailable"
          title={<Trans>音色设计需要桌面应用</Trans>}
        />
      ) : studio.loadError && !studio.hasCatalog ? (
        <AppState kind="error" title={errorTitle} actions={retry} />
      ) : !studio.loading && !engines.length ? (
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
          {studio.loading && <ListCardSkeletons status />}
          {pagination.slice(engines).map((engine) => {
            const resource = preparationOf(engine)?.resource ?? engine.resource;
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
              <TableHead width="full">
                <Trans comment="设计引擎列表的名称列">引擎</Trans>
              </TableHead>
              <TableHead
                truncate="md"
                className="hidden @min-[520px]:table-cell"
              >
                <Trans comment="设计引擎可用的计算设备列">设备</Trans>
              </TableHead>
              <TableHead truncate="md">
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
            {studio.loading && (
              <ListSkeletonRows compact={embedded}>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    <Skeleton className="size-6 shrink-0" />
                    <Skeleton className="h-4 w-28 max-w-full" />
                  </div>
                </TableCell>
                <TableCell
                  truncate="md"
                  className="hidden @min-[520px]:table-cell"
                >
                  <Skeleton className="h-3 w-16" />
                </TableCell>
                <TableCell truncate="md">
                  <Skeleton className="h-4 w-14" />
                </TableCell>
                <TableCell width="icon" />
              </ListSkeletonRows>
            )}
            {pagination.slice(engines).map((engine) => {
              const resource =
                preparationOf(engine)?.resource ?? engine.resource;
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
                    truncate="md"
                    className="hidden @min-[520px]:table-cell"
                  >
                    {engine.devices.map(synthesisDeviceLabel).join(" · ") ||
                      t({ message: "本机没有可用设备" })}
                  </TableCell>
                  <TableCell truncate="md">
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
      {embedded && studio.refreshing && <ListRefreshing label={loadingLabel} />}
      {studio.loadError && studio.hasCatalog && (
        <ListRefreshError message={errorTitle} action={retry} />
      )}
      <ListResults
        scroll={!embedded}
        loadingLabel={studio.loading ? loadingLabel : undefined}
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

      <DesignEngineDetails
        engine={selected}
        studio={studio}
        preparation={selected ? preparationOf(selected) : undefined}
        onClose={() => setSelectedId(null)}
        onPrepare={() =>
          void studio.run(async () => {
            if (!selected) return;
            setConfirming({
              engine: selected,
              storage: await commands.getStorageStatus(),
            });
          })
        }
      />

      <Dialog
        open={!!confirming}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <Trans>准备音色设计资源</Trans>
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogDescription className="font-medium text-foreground">
              {confirming?.engine.name}
            </DialogDescription>
            {confirming && (
              <dl className="flex flex-col gap-2.5 text-sm">
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted-foreground">
                    <Trans>待下载体积</Trans>
                  </dt>
                  <dd className="font-medium tabular-nums">
                    {formatBytes(confirming.engine.missing_bytes)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted-foreground">
                    <Trans comment="存储位置所在磁盘的可用空间">可用空间</Trans>
                  </dt>
                  <dd
                    className={
                      confirming.storage.available_bytes != null &&
                      confirming.storage.available_bytes <
                        (confirming.engine.missing_bytes ?? 0)
                        ? "font-medium text-destructive tabular-nums"
                        : "tabular-nums"
                    }
                  >
                    {formatBytes(confirming.storage.available_bytes)}
                  </dd>
                </div>
                <div className="flex flex-col gap-1 border-t border-border pt-2.5">
                  <dt className="text-xs text-muted-foreground">
                    <Trans comment="下载缓存所在目录">存储位置</Trans>
                  </dt>
                  <dd
                    className="text-xs wrap-anywhere text-muted-foreground"
                    title={confirming.storage.cache_dir}
                  >
                    {confirming.storage.cache_dir}
                  </dd>
                </div>
              </dl>
            )}
          </DialogBody>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              <Trans comment="关闭资源准备确认，不发起下载">取消</Trans>
            </DialogClose>
            <Button
              disabled={
                !confirming ||
                studio.pending ||
                (confirming.storage.available_bytes != null &&
                  confirming.storage.available_bytes <
                    (confirming.engine.missing_bytes ?? 0))
              }
              onClick={() => {
                if (confirming) {
                  void studio.start(
                    {
                      kind: "prepare_design",
                      engine: confirming.engine.id,
                    },
                    null,
                    preparationScope(confirming.engine.id),
                  );
                  setConfirming(null);
                }
              }}
            >
              <Trans comment="确认下载所列设计资源">确认准备</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const DesignEngineDetails = ({
  engine,
  studio,
  preparation,
  onClose,
  onPrepare,
}: {
  engine: DesignEngineEntry | undefined;
  studio: VoiceStudio;
  preparation: VoiceStudio["jobs"][number] | undefined;
  onClose: () => void;
  onPrepare: () => void;
}) => {
  const resource = preparation?.resource ?? engine?.resource;
  const failure = resource != null ? failureKind(resource) : null;
  const scope = engine ? preparationScope(engine.id) : "";
  const hasScopedJob =
    !!scope && studio.jobs.some((job) => studio.scopeForJob(job.id) === scope);
  return (
    <Dialog open={!!engine} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {engine && resource != null && (
          <>
            <DialogHeader>
              <DialogTitle>{engine.name}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {hasScopedJob && <StudioJobs studio={studio} scope={scope} />}
              {!hasScopedJob && <ResourceProgressPanel resource={resource} />}
              {!hasScopedJob && failure && (
                <ModelFailureNotice failure={failure} />
              )}
              <EngineProperties engine={engine} resource={resource} />
              {!engine.ready && (
                <p className="text-xs leading-5 text-muted-foreground">
                  <Trans>准备资源不影响已保存的音色和工程。</Trans>
                </p>
              )}
            </DialogBody>
            {!engine.ready && (
              <DialogFooter>
                <Button
                  disabled={
                    !engine.devices.length || studio.pending || !!preparation
                  }
                  onClick={onPrepare}
                >
                  <Trans comment="查看设计权重下载确认">准备资源</Trans>
                </Button>
              </DialogFooter>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

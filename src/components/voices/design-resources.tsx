import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { DetailHero } from "@/components/detail-hero";
import { SectionTag } from "@/components/detail-properties";
import { ChevronRightIcon, SlidersHorizontalIcon } from "@/components/icons";
import type { ListView } from "@/components/list-view-menu";
import { ModelLogo } from "@/components/models/model-logo";
import {
  ListProgressBar,
  ListTransferText,
  ModelFailureNotice,
  ResourceProgressPanel,
} from "@/components/models/model-resource-feedback";
import { ResourceStateBadge } from "@/components/models/resource-state-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  commands,
  type DesignEngineEntry,
  type StorageStatus,
} from "@/lib/bindings";
import { failureKind, formatBytes, variantOf } from "@/lib/models";
import { cn } from "@/lib/utils";
import { StudioJobs } from "./studio-jobs";

function preparationScope(engineId: string): string {
  return JSON.stringify(["design-engine-resource", engineId]);
}

/** 引擎属性瓦片：与模型属性一致的双列“标签在上、值在下”排布。 */
function EngineProperties({ engine }: { engine: DesignEngineEntry }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 py-1">
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="text-xs text-muted-foreground">
          <Trans>待下载体积</Trans>
        </dt>
        <dd className="text-sm tabular-nums">
          {formatBytes(engine.missing_bytes)}
        </dd>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="text-xs text-muted-foreground">
          <Trans>试听文本上限</Trans>
        </dt>
        <dd className="text-sm tabular-nums">{engine.text_max_chars}</dd>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="text-xs text-muted-foreground">
          <Trans>声音描述上限（字节）</Trans>
        </dt>
        <dd className="text-sm tabular-nums">{engine.description_max_bytes}</dd>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="text-xs text-muted-foreground">
          <Trans>声音描述上限（字符）</Trans>
        </dt>
        <dd className="text-sm tabular-nums">
          {engine.description_max_chars ?? "—"}
        </dd>
      </div>
    </dl>
  );
}

export function DesignResources({
  studio,
  query = "",
  view = "table",
}: {
  studio: VoiceStudio;
  query?: string;
  view?: ListView;
}) {
  const { t } = useLingui();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{
    engine: DesignEngineEntry;
    storage: StorageStatus;
  } | null>(null);
  if (!studio.desktop)
    return (
      <AppState
        kind="unavailable"
        title={<Trans>音色设计需要桌面应用</Trans>}
      />
    );
  if (studio.loadError) {
    return (
      <AppState
        kind="error"
        title={<Trans>无法读取声音工作室状态</Trans>}
        actions={
          <Button variant="outline" onClick={studio.retryLoad}>
            <Trans comment="重新读取设计引擎目录">重试</Trans>
          </Button>
        }
      />
    );
  }
  if (!studio.engines.length) {
    if (studio.loading || studio.pending)
      return (
        <p role="status" className="text-sm text-muted-foreground">
          <Trans>正在读取音色设计引擎…</Trans>
        </p>
      );
    return (
      <AppState
        title={<Trans>暂无音色设计引擎</Trans>}
        description={<Trans>此版本未提供音色设计模型。</Trans>}
      />
    );
  }
  const engines = studio.engines.filter((engine) =>
    `${engine.name} ${engine.id}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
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
  return (
    <section
      className="flex min-w-0 flex-1 flex-col"
      aria-label={t({
        comment: "独立于朗读模型的资源目录",
        message: "音色设计引擎",
      })}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        {!engines.length ? null : view === "cards" ? (
          <div className="grid resource-card-columns gap-4">
            {engines.map((engine) => {
              const resource =
                preparationOf(engine)?.resource ?? engine.resource;
              return (
                <button
                  key={engine.id}
                  type="button"
                  aria-pressed={selectedId === engine.id}
                  onClick={() =>
                    setSelectedId(selectedId === engine.id ? null : engine.id)
                  }
                  className={cn(
                    "relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-card p-4 text-left transition-colors outline-none hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring",
                    selectedId === engine.id && "border-ring/60 bg-accent/30",
                  )}
                >
                  <span className="flex items-start gap-3">
                    <ModelLogo backend={engine.id} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {engine.name}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
                        <span className="truncate">
                          {engine.devices.join(" · ") ||
                            t({ message: "本机没有可用设备" })}
                        </span>
                        <ListTransferText state={resource} />
                      </span>
                    </span>
                    <ResourceStateBadge resource={resource} />
                  </span>
                  <span className="mt-auto flex items-center justify-end gap-1 pt-1 text-xs text-muted-foreground">
                    <Trans comment="打开设计引擎详情面板">管理引擎</Trans>
                    <ChevronRightIcon className="size-3.5" />
                  </span>
                  <ListProgressBar state={resource} />
                </button>
              );
            })}
          </div>
        ) : (
          <div className="@container min-w-0">
            <div
              aria-hidden="true"
              className="hidden gap-4 border-b px-3 py-2 text-xs text-muted-foreground @min-[560px]:grid @min-[560px]:resource-design-columns"
            >
              <span>
                <Trans comment="设计引擎列表的名称列">引擎</Trans>
              </span>
              <span>
                <Trans comment="设计引擎可用的计算设备列">设备</Trans>
              </span>
              <span>
                <Trans comment="模型资源状态列">资源状态</Trans>
              </span>
              <span />
            </div>
            <ul className="border-b border-border">
              {engines.map((engine) => {
                const resource =
                  preparationOf(engine)?.resource ?? engine.resource;
                const active = selectedId === engine.id;
                return (
                  <li
                    key={engine.id}
                    className={cn(
                      "relative overflow-hidden border-b border-border last:border-b-0",
                      active ? "bg-accent/30" : "hover:bg-accent/40",
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedId(active ? null : engine.id)}
                      className="grid w-full resource-compact-columns items-center gap-x-4 gap-y-1.5 p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring @min-[560px]:resource-design-columns"
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <ModelLogo backend={engine.id} size="sm" />
                        <span className="truncate text-sm font-medium">
                          {engine.name}
                        </span>
                      </span>
                      <span className="col-span-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums @min-[560px]:col-span-1 @min-[560px]:row-start-auto">
                        <span className="truncate">
                          {engine.devices.join(" · ") ||
                            t({ message: "本机没有可用设备" })}
                        </span>
                        <ListTransferText state={resource} />
                      </span>
                      <span className="flex flex-col items-start gap-1">
                        <ResourceStateBadge resource={resource} />
                      </span>
                      <ChevronRightIcon className="col-start-2 row-start-1 size-4 justify-self-end text-muted-foreground @min-[560px]:col-start-auto @min-[560px]:row-start-auto" />
                    </button>
                    <ListProgressBar state={resource} />
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {!engines.length && (
          <AppState kind="search" title={<Trans>没有匹配的模型</Trans>} />
        )}
      </div>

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
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>准备音色设计资源</Trans>
            </DialogTitle>
            <DialogDescription>{confirming?.engine.name}</DialogDescription>
          </DialogHeader>
          {confirming && (
            <div className="space-y-2 text-sm">
              <p>
                <Trans>
                  待下载：{formatBytes(confirming.engine.missing_bytes)}
                </Trans>
              </p>
              <p className="break-all">{confirming.storage.cache_dir}</p>
              <p>
                <Trans>
                  可用空间：{formatBytes(confirming.storage.available_bytes)}
                </Trans>
              </p>
            </div>
          )}
          <DialogFooter>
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
    </section>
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
  const { t } = useLingui();
  const resource = preparation?.resource ?? engine?.resource;
  const failure = resource != null ? failureKind(resource) : null;
  const scope = engine ? preparationScope(engine.id) : "";
  const hasScopedJob =
    !!scope && studio.jobs.some((job) => studio.scopeForJob(job.id) === scope);
  return (
    <Dialog open={!!engine} onOpenChange={(open) => !open && onClose()}>
      <DialogContent padding="none" className="sm:max-w-lg">
        {engine && resource != null && (
          <>
            {/* Hero 卡头：与模型详情弹窗同构的“档案卡”第一层。 */}
            <DetailHero>
              <div className="flex min-w-0 items-center gap-3 pr-8">
                <ModelLogo backend={engine.id} size="lg" />
                <div className="min-w-0 flex-1">
                  <DialogTitle className="truncate">{engine.name}</DialogTitle>
                  <DialogDescription className="truncate">
                    {engine.devices.join(" · ") ||
                      t({ message: "本机没有可用设备" })}
                  </DialogDescription>
                </div>
                <ResourceStateBadge resource={resource} />
              </div>
            </DetailHero>
            <div className="flex flex-col gap-4 px-5 pt-4">
              {hasScopedJob && <StudioJobs studio={studio} scope={scope} />}
              {!hasScopedJob &&
                ["Downloading", "Preparing", "Paused"].includes(
                  variantOf(resource),
                ) && (
                  <div className="rounded-xl bg-muted/40 p-4">
                    <ResourceProgressPanel resource={resource} />
                  </div>
                )}
              {!hasScopedJob && failure && (
                <ModelFailureNotice failure={failure} />
              )}
              <section className="flex flex-col gap-3">
                <SectionTag icon={SlidersHorizontalIcon}>
                  <Trans comment="设计引擎的设备与输入限制分组">模型属性</Trans>
                </SectionTag>
                <EngineProperties engine={engine} />
              </section>
              <p className="pb-1 text-xs leading-5 text-muted-foreground">
                <Trans>准备资源不影响已保存的音色和工程。</Trans>
              </p>
            </div>
            <DialogFooter className="m-0">
              {!engine.ready && (
                <Button
                  disabled={
                    !engine.devices.length || studio.pending || !!preparation
                  }
                  onClick={onPrepare}
                >
                  <Trans comment="查看设计权重下载确认">准备资源</Trans>
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

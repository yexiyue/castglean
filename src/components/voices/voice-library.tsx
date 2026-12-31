import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  AiVoiceIcon,
  AudioWaveformIcon,
  DownloadIcon,
  UploadIcon,
} from "@/components/icons";
import { ModelInventoryRefresh } from "@/components/models/model-inventory-progress";
import { ResourceStatus } from "@/components/models/model-resource-feedback";
import { ModelSelect } from "@/components/models/model-select";
import { PageShell } from "@/components/page-shell";
import {
  ListPage,
  ListRefreshError,
  ListResults,
  ListToolbar,
  type ListView,
  ListViewToggle,
} from "@/components/resource-list";
import { Button, buttonVariants } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { useModelResources } from "@/hooks/use-model-resources";
import { useOrderedVoiceModels } from "@/hooks/use-speech-model-order";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import { useVoiceTransfers } from "@/hooks/use-voice-transfers";
import type { OfficialVoice } from "@/lib/bindings";
import { setupDestinationVisible } from "@/lib/clone-destination";
import { useWorkspaceState } from "@/lib/desktop-session";
import { hasPreparationFeedback, modelId } from "@/lib/models";
import { AUDITION_TEXT, presetPlayable } from "@/lib/voice-audition";
import { presetVoiceCatalog } from "@/lib/voices";
import { AuditionPanel } from "./audition-panel";
import { ImportVoiceDialog } from "./import-voice-dialog";
import { OfficialCatalogDialog } from "./official-catalog-dialog";
import { VoiceInspector, VoiceInspectorSplit } from "./voice-inspector";
import { PresetVoiceItemMenu } from "./voice-item-menu";
import { VoiceLibraryPanel } from "./voice-library-panel";
import { VoiceLibraryRows } from "./voice-library-rows";
import { VoiceTransferTasks } from "./voice-transfer-tasks";

export function VoiceLibrary() {
  const { t } = useLingui();
  const {
    library = "preset",
    model = "all",
    officialId,
    catalog,
  } = useSearch({ from: "/voices/" });
  const navigate = useNavigate({ from: "/voices/" });
  const resources = useModelResources();
  const entries = useOrderedVoiceModels(
    resources.entries,
    library === "preset" && model === "all",
  );
  const transfers = useVoiceTransfers();
  const studio = useVoiceStudio();
  const creationSearch = {
    entry: "library",
    library: library === "library" ? "library" : undefined,
  } as const;
  const [query, setQuery] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [officialCatalogOpen, setOfficialCatalogOpen] = useState(
    !!officialId || !!catalog,
  );
  const [focusVoiceId, setFocusVoiceId] = useState<string | null>(null);
  const [official, setOfficial] = useState<OfficialVoice[]>([]);
  useEffect(() => {
    if (officialId || catalog) setOfficialCatalogOpen(true);
  }, [officialId, catalog]);
  useEffect(() => {
    if (catalog && officialCatalogOpen)
      setupDestinationVisible("official_voices");
  }, [catalog, officialCatalogOpen]);
  function openImport(voices: OfficialVoice[] = []) {
    setOfficial(voices);
    setImportOpen(true);
  }
  function handleOfficialCatalogOpenChange(next: boolean) {
    setOfficialCatalogOpen(next);
    if (!next && (officialId || catalog)) {
      void navigate({
        search: (previous) => ({
          ...previous,
          officialId: undefined,
          catalog: undefined,
        }),
        replace: true,
      });
    }
  }
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useWorkspaceState<ListView>(
    "voices",
    "listView",
    "cards",
  );
  const presets = presetVoiceCatalog(
    entries.filter((entry) => model === "all" || modelId(entry) === model),
  );
  const search = query.trim().toLocaleLowerCase();
  const visiblePresets = presets.filter((item) =>
    `${item.name} ${item.model.name} ${item.id} ${item.model.backend}/${item.model.model} ${item.description ?? ""}`
      .toLocaleLowerCase()
      .includes(search),
  );
  const voice = presets.find((item) => item.key === selected);
  const browser = !isTauri();
  const initialLoading = resources.loading && !resources.hasSnapshot;
  const loadingLabel = t`正在读取预置音色…`;
  const errorTitle = t`预置音色读取失败`;
  const activePresetJob = studio.jobs.find(
    (job) =>
      (job.state === "Queued" || job.state === "Running") &&
      job.request.kind === "audition" &&
      job.request.voice.kind === "preset",
  );
  const loadingPresetKey =
    activePresetJob?.request.kind === "audition" &&
    activePresetJob.request.voice.kind === "preset"
      ? JSON.stringify([
          activePresetJob.request.backend,
          activePresetJob.request.model,
          activePresetJob.request.voice.voice,
        ])
      : null;

  function copyPresetId(key: string) {
    const target = presets.find((item) => item.key === key);
    if (!target) return;
    void navigator.clipboard?.writeText(target.id).then(
      () => {
        toast.add({
          type: "success",
          title: t`已复制音色 ID「${target.id}」`,
        });
      },
      () => {},
    );
  }

  function openPresetModel(key: string) {
    const target = presets.find((item) => item.key === key);
    if (!target) return;
    void navigate({
      to: "/models",
      search: { model: modelId(target.model) },
    });
  }

  function quickPlayPreset(key: string) {
    const target = presets.find((item) => item.key === key);
    if (!target) return;
    setSelected(key);
    const device = target.model.available_devices[0];
    if (
      target.model.resource !== "Ready" ||
      !device ||
      studio.pending ||
      loadingPresetKey === key
    ) {
      return;
    }
    void studio.start(
      {
        kind: "audition",
        backend: target.model.backend,
        model: target.model.model,
        device,
        voice: { kind: "preset", voice: target.id },
        text: AUDITION_TEXT,
        style: null,
      },
      null,
    );
  }
  const retry = (
    <Button variant="outline" onClick={() => void resources.refresh()}>
      <Trans>重试读取</Trans>
    </Button>
  );
  return (
    <PageShell
      active="voices"
      fill
      title={t({ comment: "共享音色资产管理页面", message: "音色中心" })}
      description={t({ message: "设计、试听并管理可跨工程复用的声音。" })}
      navigation={
        browser ? undefined : (
          <Tabs
            value={library}
            onValueChange={(value) => {
              setSelected(null);
              void navigate({
                search: (previous) => ({
                  ...previous,
                  library: value === "library" ? "library" : "preset",
                }),
              });
            }}
          >
            <TabsList variant="line">
              <TabsTrigger value="preset">
                <Trans comment="当前模型真实附带的声音目录">预置音色</Trans>
              </TabsTrigger>
              <TabsTrigger value="library">
                <Trans comment="本地已保存的模型无关音色，含官方与个人音色">
                  音色库
                </Trans>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )
      }
      actions={
        browser ? undefined : (
          <>
            <Button
              variant="outline"
              onClick={() => setOfficialCatalogOpen(true)}
            >
              <DownloadIcon data-icon="inline-start" />
              <Trans comment="打开官方音色目录弹窗">获取官方音色</Trans>
            </Button>
            <Button variant="outline" onClick={() => openImport()}>
              <UploadIcon data-icon="inline-start" />
              <Trans comment="打开真实批量导入音色包对话框">导入音色包</Trans>
            </Button>
            <Link
              to="/voices/design"
              search={creationSearch}
              className={buttonVariants({ variant: "outline" })}
            >
              <AiVoiceIcon data-icon="inline-start" />
              <Trans>文字设计</Trans>
            </Link>
            <Link
              to="/voices/clone"
              search={creationSearch}
              className={buttonVariants()}
            >
              <AudioWaveformIcon data-icon="inline-start" />
              <Trans>音色克隆</Trans>
            </Link>
          </>
        )
      }
    >
      {browser ? (
        <ListPage>
          <BrowserPreviewGuide
            className="min-h-80"
            summary={
              <Trans>
                预置音色、音色包导入与音色创建依赖本机模型和文件，请在桌面应用中使用。
              </Trans>
            }
          />
        </ListPage>
      ) : library === "library" ? (
        <VoiceLibraryPanel
          transfers={transfers}
          view={view}
          viewControl={<ListViewToggle value={view} onChange={setView} />}
          focusVoiceId={focusVoiceId}
          onFocusHandled={() => setFocusVoiceId(null)}
          onImport={() => openImport()}
          onOpenOfficialCatalog={() => setOfficialCatalogOpen(true)}
        />
      ) : (
        <VoiceInspectorSplit
          activeId={voice?.key}
          inspector={
            voice ? (
              <VoiceInspector
                key={voice.key}
                title={voice.name}
                actions={
                  <PresetVoiceItemMenu
                    voiceName={voice.name}
                    onCopyId={() => copyPresetId(voice.key)}
                    onOpenModel={() => openPresetModel(voice.key)}
                  />
                }
                onClose={() => setSelected(null)}
              >
                <AuditionPanel
                  key={voice.key}
                  layout="panel"
                  studio={studio}
                  voice={{ kind: "preset", voice: voice.id }}
                  fixedModel={modelId(voice.model)}
                  context={
                    <div
                      className="flex flex-col gap-1"
                      data-slot="preset-source"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <span className="min-w-0 flex-1 text-sm wrap-anywhere">
                          {voice.model.name}
                        </span>
                        {(!voice.model.available_devices.length ||
                          !hasPreparationFeedback(voice.model.resource)) && (
                          <ResourceStatus
                            name={voice.model.name}
                            resource={voice.model.resource}
                          />
                        )}
                      </div>
                      {voice.description && (
                        <span className="text-sm wrap-anywhere">
                          {voice.description}
                        </span>
                      )}
                      <span className="text-xs wrap-anywhere text-muted-foreground">
                        {modelId(voice.model)} · {voice.id}
                      </span>
                    </div>
                  }
                />
              </VoiceInspector>
            ) : null
          }
        >
          <ListPage>
            <ListToolbar
              leading={
                <>
                  <SearchInput
                    className="w-44 max-w-full @min-[34rem]/list:w-64"
                    aria-label={t`搜索预置音色`}
                    placeholder={t`搜索音色或模型…`}
                    value={query}
                    onValueChange={setQuery}
                  />
                  <div className="w-44 max-w-full">
                    <ModelSelect
                      options={[
                        {
                          value: "all",
                          label: t({
                            comment: "不限制音色所属模型的筛选项",
                            message: "全部模型",
                          }),
                        },
                        ...resources.entries.map((entry) => ({
                          value: modelId(entry),
                          label: entry.name,
                        })),
                      ]}
                      disabled={!resources.hasSnapshot}
                      value={model}
                      onChange={(value) => {
                        setSelected(null);
                        void navigate({
                          search: (previous) => ({
                            ...previous,
                            model: value,
                          }),
                        });
                      }}
                    />
                  </div>
                </>
              }
              trailing={
                <>
                  {resources.loading && (
                    <ModelInventoryRefresh label={loadingLabel} />
                  )}
                  <ListViewToggle value={view} onChange={setView} />
                </>
              }
            />
            <VoiceTransferTasks
              transfers={transfers}
              onPreview={() => openImport()}
            />
            {resources.error && resources.hasSnapshot && (
              <ListRefreshError message={errorTitle} action={retry} />
            )}
            <ListResults busy={initialLoading}>
              {initialLoading ? (
                <VoiceLibraryRows preset view={view} items={[]} loading />
              ) : resources.error && !resources.hasSnapshot ? (
                <AppState
                  kind="error"
                  title={errorTitle}
                  description={<Trans>请重新读取模型资源目录。</Trans>}
                  actions={retry}
                />
              ) : visiblePresets.length > 0 ? (
                <VoiceLibraryRows
                  preset
                  view={view}
                  activeId={selected}
                  loadingPlayId={loadingPresetKey}
                  resetKey={`${model}|${query.trim()}`}
                  items={visiblePresets.map((item) => ({
                    id: item.key,
                    name: item.name,
                    detail: item.id,
                    description: item.description,
                    showId: item.showId,
                    source: item.model.name,
                    sourceDetail: `${item.model.backend}/${item.model.model || "—"}`,
                    resource: item.model.resource,
                    playable: presetPlayable(entries, {
                      kind: "preset",
                      backend: item.model.backend,
                      model: item.model.model,
                      voice: item.id,
                    }),
                    isDefault: item.model.default_voice === item.id,
                  }))}
                  onQuickPlay={quickPlayPreset}
                  onOpen={setSelected}
                  presetActions={{
                    onOpen: setSelected,
                    onCopyId: copyPresetId,
                    onOpenModel: openPresetModel,
                  }}
                />
              ) : query.trim() || model !== "all" ? (
                <AppState
                  kind="search"
                  title={<Trans>没有匹配的音色</Trans>}
                  actions={
                    <Button
                      variant="outline"
                      onClick={() => {
                        setQuery("");
                        void navigate({
                          search: (previous) => ({
                            ...previous,
                            model: "all",
                          }),
                        });
                      }}
                    >
                      {model === "all" ? (
                        <Trans>清除搜索</Trans>
                      ) : (
                        <Trans>清除筛选</Trans>
                      )}
                    </Button>
                  }
                />
              ) : (
                <AppState
                  kind="empty"
                  title={<Trans>没有可用的预置音色</Trans>}
                  description={
                    <Trans>在模型中心查看支持预置声音的模型。</Trans>
                  }
                  actions={
                    <Link to="/models" className={buttonVariants()}>
                      <Trans comment="进入模型资源目录">模型中心</Trans>
                    </Link>
                  }
                />
              )}
            </ListResults>
          </ListPage>
        </VoiceInspectorSplit>
      )}
      <ImportVoiceDialog
        official={official}
        open={importOpen}
        onOpenChange={setImportOpen}
        transfers={transfers}
      />
      {!browser && (
        <OfficialCatalogDialog
          open={officialCatalogOpen}
          onOpenChange={handleOfficialCatalogOpenChange}
          initialId={officialId}
          transfers={transfers}
          onImportOfficial={(voices) => openImport(voices)}
          onOpenLocalVoice={(localId) => {
            handleOfficialCatalogOpenChange(false);
            setFocusVoiceId(localId);
            void navigate({
              search: (previous) => ({
                ...previous,
                library: "library",
                officialId: undefined,
                catalog: undefined,
              }),
            });
          }}
        />
      )}
    </PageShell>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { AppState } from "@/components/app-state";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import { PlusIcon, UploadIcon } from "@/components/icons";
import {
  ModelInventoryProgress,
  ModelInventoryRefresh,
} from "@/components/models/model-inventory-progress";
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
import { useModelResources } from "@/hooks/use-model-resources";
import { useOrderedVoiceModels } from "@/hooks/use-speech-model-order";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import { useVoiceTransfers } from "@/hooks/use-voice-transfers";
import type { OfficialVoice } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { modelId } from "@/lib/models";
import { presetVoiceCatalog } from "@/lib/voices";
import { AuditionPanel } from "./audition-panel";
import { ImportVoiceDialog } from "./import-voice-dialog";
import { MyVoiceLibrary } from "./my-voice-library";
import { OfficialVoices } from "./official-voices";
import { VoiceInspector, VoiceInspectorSplit } from "./voice-inspector";
import { VoiceLibraryRows } from "./voice-library-rows";
import { VoiceTransferTasks } from "./voice-transfer-tasks";

export function VoiceLibrary() {
  const { t } = useLingui();
  const {
    library = "preset",
    model = "all",
    officialId,
  } = useSearch({ from: "/voices/" });
  const navigate = useNavigate({ from: "/voices/" });
  const resources = useModelResources();
  const entries = useOrderedVoiceModels(
    resources.entries,
    library === "preset" && model === "all",
  );
  const transfers = useVoiceTransfers();
  const studio = useVoiceStudio();
  const [query, setQuery] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [official, setOfficial] = useState<OfficialVoice[]>([]);
  function openImport(voices: OfficialVoice[] = []) {
    setOfficial(voices);
    setImportOpen(true);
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
    `${item.name} ${item.model.name} ${item.id} ${item.model.backend}/${item.model.model}`
      .toLocaleLowerCase()
      .includes(search),
  );
  const voice = presets.find((item) => item.key === selected);
  const browser = !isTauri();
  const initialLoading = resources.loading && !resources.hasSnapshot;
  const loadingLabel = t`正在读取预置音色…`;
  const errorTitle = t`预置音色读取失败`;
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
                  library:
                    value === "mine" || value === "official" ? value : "preset",
                }),
              });
            }}
          >
            <TabsList variant="line">
              <TabsTrigger value="preset">
                <Trans comment="当前模型真实附带的声音目录">预置音色</Trans>
              </TabsTrigger>
              <TabsTrigger value="official">
                <Trans>官方音色</Trans>
              </TabsTrigger>
              <TabsTrigger value="mine">
                <Trans comment="用户已确认保存的模型无关音色">我的音色</Trans>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )
      }
      actions={
        browser ? undefined : (
          <>
            <Button variant="outline" onClick={() => openImport()}>
              <UploadIcon data-icon="inline-start" />
              <Trans comment="打开真实批量导入音色包对话框">导入音色包</Trans>
            </Button>
            <Link to="/voices/new" className={buttonVariants()}>
              <PlusIcon data-icon="inline-start" />
              <Trans comment="打开音色创建工作台">创建音色</Trans>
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
      ) : library === "official" ? (
        <OfficialVoices
          key={officialId}
          initialId={officialId}
          transfers={transfers}
          openImport={openImport}
        />
      ) : library === "mine" ? (
        <MyVoiceLibrary
          transfers={transfers}
          view={view}
          viewControl={<ListViewToggle value={view} onChange={setView} />}
          onImport={() => openImport()}
        />
      ) : (
        <VoiceInspectorSplit
          activeId={voice?.key}
          inspector={
            voice ? (
              <VoiceInspector
                key={voice.key}
                title={voice.name}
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
                        <ResourceStatus
                          name={voice.model.name}
                          resource={voice.model.resource}
                        />
                      </div>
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
                      allowAll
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
                  {resources.loading && resources.hasSnapshot && (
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
            {initialLoading && <ModelInventoryProgress />}
            <ListResults
              loadingLabel={initialLoading ? loadingLabel : undefined}
            >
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
                  resetKey={`${model}|${query.trim()}`}
                  items={visiblePresets.map((item) => ({
                    id: item.key,
                    name: item.name,
                    detail: item.id,
                    showId: item.showId,
                    source: item.model.name,
                    sourceDetail: `${item.model.backend}/${item.model.model || "—"}`,
                  }))}
                  onOpen={setSelected}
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
    </PageShell>
  );
}

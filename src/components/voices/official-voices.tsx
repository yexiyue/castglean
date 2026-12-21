import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { AppState } from "@/components/app-state";
import { Disclosure } from "@/components/disclosure";
import { ListPage, ListResults, ListToolbar } from "@/components/resource-list";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { SearchInput } from "@/components/ui/search-input";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import {
  commands,
  type OfficialCatalog,
  type OfficialVoice,
} from "@/lib/bindings";
import { formatBytes } from "@/lib/models";
import { InlineVoicePreview } from "./inline-voice-preview";
import {
  isNoncommercialLicense,
  sharedLicense,
  VoiceTerms,
  voiceModelName,
} from "./official-voice-details";
import { useVoiceAnalysisText, VoiceAnalysisLine } from "./voice-analysis";
import { VoiceTransferTasks } from "./voice-transfer-tasks";

export function OfficialVoices({
  initialId,
  transfers,
  openImport,
}: {
  initialId?: string;
  transfers: VoiceTransfers;
  openImport: (voices?: OfficialVoice[]) => void;
}) {
  const { t } = useLingui();
  const [catalog, setCatalog] = useState<OfficialCatalog | null>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const analysisText = useVoiceAnalysisText();
  const [query, setQuery] = useState(initialId ?? "");
  const [group, setGroup] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh the host inventory after completed imports and explicit retries
  useEffect(() => {
    // Re-read installation state after a completed import or explicit retry.
    let active = true;
    setFailed(false);
    setCatalog(undefined);
    void commands.officialVoiceCatalog().then(
      (value) => {
        if (active) setCatalog(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [transfers.revision, attempt]);
  const names: Record<string, string> = {
    narrator: t`旁白`,
    "young-m": t`青年男声`,
    "young-f": t`青年女声`,
    "mature-m": t`成熟男声`,
    "mature-f": t`成熟女声`,
    special: t`特色角色`,
  };
  const voices = catalog?.voices ?? [];
  const groups = [...new Set(voices.map((v) => v.group))];
  const visible = voices.filter(
    (v) =>
      (!group || group === v.group) &&
      [
        v.id,
        v.name,
        names[v.group],
        v.description,
        analysisText(v.analysis),
        v.preview_model,
        ...v.models,
        ...v.models.map(voiceModelName),
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const common = sharedLicense(visible);
  const first = visible[0];
  const sameModels = visible.every(
    (v) =>
      v.preview_model === first.preview_model &&
      v.models.length === first.models.length &&
      v.models.every((model, index) => model === first.models[index]),
  );
  const missing = visible.filter((v) => !v.installed);
  return (
    <ListPage>
      <VoiceTransferTasks
        transfers={transfers}
        onPreview={() => openImport()}
      />
      {failed ? (
        <AppState
          kind="error"
          title={<Trans>官方音色目录读取失败</Trans>}
          actions={
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAttempt((v) => v + 1)}
            >
              <Trans>重试读取</Trans>
            </Button>
          }
        />
      ) : catalog === undefined ? (
        <AppState kind="loading" title={<Trans>读取中…</Trans>} />
      ) : !catalog || !voices.length ? (
        <AppState title={<Trans>当前版本暂无已发布的官方音色。</Trans>} />
      ) : (
        <>
          <ListToolbar
            leading={
              <>
                <SearchInput
                  className="w-40 max-w-full @min-[34rem]/list:w-64"
                  aria-label={t`搜索官方音色`}
                  placeholder={t`搜索音色`}
                  value={query}
                  onValueChange={setQuery}
                />
                <NativeSelect
                  aria-label={t`音色分组`}
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                >
                  <option value="">
                    <Trans>全部分组</Trans>
                  </option>
                  {groups.map((id) => (
                    <option key={id} value={id}>
                      {names[id] ?? id}
                    </option>
                  ))}
                </NativeSelect>
              </>
            }
            trailing={
              missing.length > 1 && (
                <Button
                  variant="outline"
                  disabled={transfers.busy}
                  onClick={() => openImport(missing)}
                >
                  <Trans>下载筛选结果（{missing.length}）</Trans>
                </Button>
              )
            }
          />
          {common && <VoiceDetails voice={first} showModels={sameModels} />}
          <ListResults>
            {!visible.length ? (
              <AppState
                kind="search"
                title={<Trans>没有符合条件的音色</Trans>}
                actions={
                  <Button
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      setGroup("");
                    }}
                  >
                    <Trans>清除筛选</Trans>
                  </Button>
                }
              />
            ) : (
              <ul className="divide-y">
                {visible.map((v) => (
                  <OfficialVoiceRow
                    key={v.id}
                    voice={v}
                    details={!common ? "all" : sameModels ? "none" : "models"}
                    group={names[v.group] ?? v.group}
                    busy={transfers.busy}
                    onImport={() => openImport([v])}
                  />
                ))}
              </ul>
            )}
          </ListResults>
        </>
      )}
    </ListPage>
  );
}

function OfficialVoiceRow({
  voice,
  details,
  group,
  busy,
  onImport,
}: {
  voice: OfficialVoice;
  details: "all" | "models" | "none";
  group: string;
  busy: boolean;
  onImport: () => void;
}) {
  const { t } = useLingui();
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-1 py-3">
      <div className="@min-[28rem]/list:row-span-2">
        <InlineVoicePreview
          variant="icon"
          label={t`试听「${voice.name}」`}
          name={voice.name}
          loadAudio={() => commands.officialVoicePreview(voice.id)}
        />
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 wrap-anywhere">
        <span className="text-sm font-medium">{voice.name}</span>
        <span className="text-xs text-muted-foreground">{group}</span>
      </div>
      <div className="col-start-3 row-start-1 flex justify-end @min-[28rem]/list:row-span-2">
        {voice.installed ? (
          <span className="text-xs text-muted-foreground">
            <Trans>已在音色库中</Trans>
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onImport}
          >
            <Trans>下载（{formatBytes(voice.bytes)}）</Trans>
          </Button>
        )}
      </div>
      <p className="col-span-2 col-start-2 row-start-2 text-sm wrap-anywhere text-muted-foreground @min-[28rem]/list:col-span-1 @min-[28rem]/list:col-start-2">
        {voice.description}
      </p>
      <VoiceAnalysisLine row={voice.analysis} />
      {details !== "none" && (
        <div className="col-span-2 col-start-2">
          {details === "all" ? (
            <VoiceDetails voice={voice} showModels />
          ) : (
            <ModelSummary voice={voice} />
          )}
        </div>
      )}
    </li>
  );
}

function ModelSummary({ voice }: { voice: OfficialVoice }) {
  const preview = voiceModelName(voice.preview_model);
  const models = voice.models.map(voiceModelName).join(" · ");
  return (
    <div className="flex flex-wrap gap-x-3 text-xs leading-5 text-muted-foreground">
      <span>
        <Trans>试听模型 {preview}</Trans>
      </span>
      <span>
        <Trans>实测模型 {models}</Trans>
      </span>
    </div>
  );
}

function VoiceDetails({
  voice,
  showModels,
}: {
  voice: OfficialVoice;
  showModels: boolean;
}) {
  return (
    <Disclosure
      title={
        isNoncommercialLicense(voice) ? (
          <Trans>仅限非商业用途 · 来源与使用条件</Trans>
        ) : (
          <Trans>来源与使用条件</Trans>
        )
      }
      className="-ml-1"
    >
      <div className="space-y-1 p-1">
        {showModels && <ModelSummary voice={voice} />}
        <VoiceTerms license={voice} />
      </div>
    </Disclosure>
  );
}

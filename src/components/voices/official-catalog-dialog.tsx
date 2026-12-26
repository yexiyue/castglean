import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import { Disclosure } from "@/components/disclosure";
import { DownloadIcon, InfoIcon } from "@/components/icons";
import { ListRefreshError, ListRefreshing } from "@/components/resource-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import {
  commands,
  type OfficialCatalog,
  type OfficialVoice,
} from "@/lib/bindings";
import { formatBytes, localizedModelName } from "@/lib/models";
import { cn } from "@/lib/utils";
import { officialGroupLabel } from "@/lib/voice-origin";
import { InlineVoicePreview } from "./inline-voice-preview";
import {
  isNoncommercialLicense,
  sharedLicense,
  VoiceTerms,
} from "./official-voice-details";
import { useVoiceAnalysisText, VoiceAnalysisLine } from "./voice-analysis";
import { VoiceMark } from "./voice-mark";
import { VoiceTransferTasks } from "./voice-transfer-tasks";

export function OfficialCatalogDialog({
  open,
  onOpenChange,
  initialId,
  transfers,
  onImportOfficial,
  onOpenLocalVoice,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialId?: string;
  transfers: VoiceTransfers;
  onImportOfficial: (voices?: OfficialVoice[]) => void;
  onOpenLocalVoice?: (localId: string) => void;
}) {
  const { t, i18n } = useLingui();
  const analysisText = useVoiceAnalysisText();
  const [catalog, setCatalog] = useState<OfficialCatalog | null>();
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState(initialId ?? "");
  const [group, setGroup] = useState("all");
  const loaded = useRef(false);

  useEffect(() => {
    if (open && initialId) {
      setQuery(initialId);
      setGroup("all");
    }
  }, [open, initialId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh host installation state when opened, after completed imports, or on retry
  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(false);
    if (loaded.current) setRefreshing(true);
    else setCatalog(undefined);
    void commands.officialVoiceCatalog().then(
      (value) => {
        if (!active) return;
        loaded.current = true;
        setRefreshing(false);
        setCatalog(value);
      },
      () => {
        if (!active) return;
        setRefreshing(false);
        setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [open, transfers.revision, attempt]);

  const voices = catalog?.voices ?? [];
  const groups = [...new Set(voices.map((v) => v.group))];
  const visible = voices.filter(
    (v) =>
      (group === "all" || group === v.group) &&
      [
        v.id,
        v.name,
        officialGroupLabel(v.group, i18n),
        v.description,
        analysisText(v.analysis),
        v.preview_model,
        ...v.models,
        ...v.models.map((id) => localizedModelName(id, id, i18n)),
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );

  // 共享说明按整个目录判定：搜索和分组不应让说明入口出现、消失或改变。
  const shared = sharedLicense(voices);
  const first = voices[0];
  const sameModels =
    voices.length > 0 &&
    voices.every(
      (v) =>
        v.preview_model === first.preview_model &&
        v.models.length === first.models.length &&
        v.models.every((model, index) => model === first.models[index]),
    );
  const missing = visible.filter((v) => !v.installed);
  const installedCount = voices.filter((v) => v.installed).length;
  const labelInstalled = installedCount < voices.length;
  const showCatalog = !!catalog && voices.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable="large" className="gap-0 p-0">
        <DialogHeader>
          <DialogTitle>
            <Trans>官方音色目录</Trans>
          </DialogTitle>
        </DialogHeader>
        <DialogDescription className="px-6 pt-3">
          <Trans>下载后自动进入音色库，可本地编辑、试听并用于自动配音。</Trans>
        </DialogDescription>
        {showCatalog && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-6 py-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {shared && (
                <CatalogNotes
                  license={shared}
                  models={sameModels ? <ModelSummary voice={first} /> : null}
                />
              )}
              <SearchInput
                className="w-44 max-w-full sm:w-64"
                aria-label={t`搜索官方音色`}
                placeholder={t`搜索官方音色…`}
                value={query}
                onValueChange={setQuery}
              />
              {groups.length > 1 && (
                <Select
                  value={group}
                  onValueChange={(value) => setGroup(value ?? "all")}
                >
                  <SelectTrigger
                    className="w-36"
                    aria-label={t`按分组筛选官方音色`}
                  >
                    <SelectValue>
                      {group === "all"
                        ? t`全部分组`
                        : officialGroupLabel(group, i18n)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      <Trans>全部分组</Trans>
                    </SelectItem>
                    {groups.map((item) => (
                      <SelectItem key={item} value={item}>
                        {officialGroupLabel(item, i18n)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {refreshing && <ListRefreshing label={t`正在刷新官方音色…`} />}
              {missing.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={transfers.busy}
                  onClick={() => onImportOfficial(missing)}
                >
                  <DownloadIcon data-icon="inline-start" />
                  <Trans>下载筛选结果（{missing.length}）</Trans>
                </Button>
              )}
            </div>
          </div>
        )}

        <DialogBody className="min-h-0 flex-1 overflow-y-auto px-6 py-2">
          {failed && !catalog ? (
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
            <div
              role="status"
              className="divide-y divide-border"
              aria-label={t`读取中…`}
            >
              {["a", "b", "c", "d", "e"].map((slot) => (
                <div
                  key={slot}
                  className="flex items-center justify-between gap-3 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Skeleton className="size-8 shrink-0 rounded-full" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-3.5 w-56" />
                    </div>
                  </div>
                  <Skeleton className="h-7 w-24 shrink-0 rounded-md" />
                </div>
              ))}
            </div>
          ) : !showCatalog ? (
            <AppState title={<Trans>当前版本暂无已发布的官方音色。</Trans>} />
          ) : (
            <div className="space-y-3">
              <VoiceTransferTasks
                transfers={transfers}
                nonExportOnly
                onPreview={() => onImportOfficial()}
              />
              {failed && (
                <ListRefreshError
                  message={t`官方音色目录刷新失败`}
                  action={
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setAttempt((v) => v + 1)}
                    >
                      <Trans>重试读取</Trans>
                    </Button>
                  }
                />
              )}
              {visible.length === 0 ? (
                <AppState
                  title={<Trans>没有匹配的官方音色</Trans>}
                  actions={
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setQuery("");
                        setGroup("all");
                      }}
                    >
                      <Trans>清除筛选</Trans>
                    </Button>
                  }
                />
              ) : (
                <ul className="divide-y divide-border">
                  {visible.map((voice) => {
                    const localId = voice.local_id;
                    return (
                      <OfficialCatalogRow
                        key={voice.id}
                        voice={voice}
                        group={officialGroupLabel(voice.group, i18n)}
                        details={
                          shared ? (sameModels ? "none" : "models") : "all"
                        }
                        labelInstalled={labelInstalled}
                        busy={transfers.busy}
                        onImport={() => onImportOfficial([voice])}
                        onOpenLocal={
                          localId && onOpenLocalVoice
                            ? () => onOpenLocalVoice(localId)
                            : undefined
                        }
                      />
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </DialogBody>

        <DialogFooter className="flex items-center justify-between gap-2 border-t border-border bg-muted/40 px-6 py-3 sm:justify-between">
          <span className="text-xs text-muted-foreground tabular-nums">
            {showCatalog ? (
              <Trans>
                共 {voices.length} 个官方音色 · 已入库 {installedCount} 个
              </Trans>
            ) : null}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            <Trans>关闭</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OfficialCatalogRow({
  voice,
  group,
  details,
  labelInstalled,
  busy,
  onImport,
  onOpenLocal,
}: {
  voice: OfficialVoice;
  group: string;
  details: "none" | "models" | "all";
  labelInstalled: boolean;
  busy: boolean;
  onImport: () => void;
  onOpenLocal?: () => void;
}) {
  const { t } = useLingui();
  return (
    <li className="flex items-start gap-3 py-3">
      <div className="mt-0.5 shrink-0">
        <VoiceMark name={voice.name} />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium wrap-anywhere">
            {voice.name}
          </span>
          <Badge variant="secondary" className="h-5 px-1.5 text-xs">
            {group}
          </Badge>
        </div>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {voice.description}
        </p>
        <VoiceAnalysisLine row={voice.analysis} />
        {details !== "none" && (
          <div className="pt-0.5">
            {details === "all" ? (
              <VoiceDetails voice={voice} showModels />
            ) : (
              <ModelSummary voice={voice} />
            )}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        <InlineVoicePreview
          variant="compact"
          name={voice.name}
          label={t`试听「${voice.name}」`}
          loadAudio={() => commands.officialVoicePreview(voice.id)}
        />
        {voice.installed ? (
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                labelInstalled ? "text-xs text-muted-foreground" : "sr-only",
              )}
            >
              <Trans>已在音色库中</Trans>
            </span>
            {onOpenLocal && (
              <Button size="sm" variant="ghost" onClick={onOpenLocal}>
                <Trans>查看</Trans>
              </Button>
            )}
          </div>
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
    </li>
  );
}

function ModelSummary({ voice }: { voice: OfficialVoice }) {
  const { i18n } = useLingui();
  const preview = localizedModelName(
    voice.preview_model,
    voice.preview_model,
    i18n,
  );
  const models = voice.models
    .map((id) => localizedModelName(id, id, i18n))
    .join(" · ");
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

/** 条款各不相同时逐声显示来源与使用条件。 */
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

/** 来源、使用条件与共用模型的说明入口：悬停、聚焦或点击展开，不占列表行。 */
function CatalogNotes({
  license,
  models,
}: {
  license: Pick<OfficialVoice, "attribution" | "terms">;
  models: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
          />
        }
        openOnHover
        delay={250}
        aria-label={t`来源与使用条件`}
      >
        <InfoIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        {isNoncommercialLicense(license) && (
          <p className="text-xs font-medium wrap-anywhere">
            {license.attribution}
          </p>
        )}
        <VoiceTerms license={license} />
        {models}
      </PopoverContent>
    </Popover>
  );
}

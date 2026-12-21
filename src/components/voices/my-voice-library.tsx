import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Controller, useForm } from "react-hook-form";
import { AppState } from "@/components/app-state";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import {
  ListPage,
  ListRefreshError,
  ListRefreshing,
  ListResults,
  ListToolbar,
  type ListView,
} from "@/components/resource-list";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { SearchInput } from "@/components/ui/search-input";
import { toast } from "@/components/ui/toast";
import { useVoiceLibrary } from "@/hooks/use-voice-library";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import { commands, type PersonalCasting } from "@/lib/bindings";
import { useDesktopSession } from "@/lib/desktop-session";
import { VoiceEditOperations } from "@/lib/voice-edit-operations";
import { voiceFailureMessages } from "@/lib/voice-messages";
import { LibraryVoiceActions } from "./library-voice-actions";
import { useVoiceAnalysisText } from "./voice-analysis";
import { VoiceExportControl } from "./voice-export-control";
import { VoiceInspector, VoiceInspectorSplit } from "./voice-inspector";
import { VoiceLibraryRows } from "./voice-library-rows";
import { useVoicePlayer } from "./voice-player";
import { VoiceTransferTasks } from "./voice-transfer-tasks";

export function MyVoiceLibrary({
  transfers,
  view = "table",
  viewControl,
  onImport,
}: {
  transfers: VoiceTransfers;
  view?: ListView;
  viewControl?: ReactNode;
  /** 任务面板里「预览导入结果」的入口，由页面打开导入对话框。 */
  onImport: () => void;
}) {
  const { t, i18n } = useLingui();
  const { workspace } = useDesktopSession();
  const operations = useMemo(() => {
    const values = workspace("voices");
    if (!(values.editOperations instanceof VoiceEditOperations))
      values.editOperations = new VoiceEditOperations();
    return values.editOperations as VoiceEditOperations;
  }, [workspace]);
  const library = useVoiceLibrary(transfers.revision);
  const player = useVoicePlayer();
  useSyncExternalStore(
    operations.subscribe,
    operations.snapshot,
    operations.snapshot,
  );
  const completedEdits = useSyncExternalStore(
    operations.subscribe,
    operations.completionSnapshot,
    operations.completionSnapshot,
  );
  useEffect(() => {
    if (completedEdits) void library.refresh();
  }, [completedEdits, library.refresh]);
  const [query, setQuery] = useState("");
  const selection = useForm<{ ids: string[] }>({ defaultValues: { ids: [] } });
  const selected = new Set(selection.watch("ids"));
  const [detail, setDetail] = useState<string | null>(null);
  const [deletionCount, setDeletionCount] = useState(0);
  const [quickPlay, setQuickPlay] = useState<{
    voiceId: string;
    audioId: string;
  } | null>(null);
  const quickRequest = useRef(0);
  const [quickLoadingId, setQuickLoadingId] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!deletionCount) return;
    const frame = requestAnimationFrame(() => searchInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [deletionCount]);
  const [missingRecovery, setMissingRecovery] = useState<string | null>(null);
  const [missingRecoveryFailed, setMissingRecoveryFailed] = useState<
    string | null
  >(null);
  const analysisText = useVoiceAnalysisText();
  const [analyzing, setAnalyzing] = useState(false);
  const visible = library.voices.filter((voice) =>
    `${voice.name} ${voice.description ?? ""} ${analysisText(voice.analysis)}`
      .toLocaleLowerCase(i18n.locale)
      .includes(query.trim().toLocaleLowerCase(i18n.locale)),
  );
  const selectedVoices = library.voices.filter((voice) =>
    selected.has(voice.id),
  );
  const selectedIds = selectedVoices.map((voice) => voice.id);
  const hasGender = library.analysis_models?.includes("speaker-gender");
  const hasAge = library.analysis_models?.includes("speaker-age");
  const hasEncoder = library.analysis_models?.includes("speaker-ecapa");
  const hasCenters = library.analysis_models?.includes("speaker-centers");
  const pendingAnalysis = selectedVoices
    .filter(
      ({ analysis }) =>
        !analysis ||
        (hasGender && !analysis.gender_checked) ||
        (hasAge && !analysis.age_checked) ||
        (hasEncoder && hasCenters && !analysis.ecapa_v1),
    )
    .map((v) => v.id);
  function nextModel(): string | null {
    const compare = selectedVoices.some((v) => !v.analysis?.ecapa_v1);
    if (compare && hasEncoder && !hasCenters) return "speaker-centers";
    if (compare && !hasEncoder && hasCenters) return "speaker-ecapa";
    if (!hasAge && selectedVoices.some((v) => !v.analysis?.age_checked))
      return "speaker-age";
    if (!hasGender && selectedVoices.some((v) => !v.analysis?.gender_checked))
      return "speaker-gender";
    return compare && !hasEncoder ? "speaker-ecapa" : null;
  }
  const missingModel = nextModel();
  async function analyze() {
    setAnalyzing(true);
    const failed: string[] = [];
    try {
      for (let i = 0; i < pendingAnalysis.length; i += 128) {
        failed.push(
          ...(await commands.analyzeLibraryVoices(
            pendingAnalysis.slice(i, i + 128),
          )),
        );
      }
      if (failed.length) {
        const names = library.voices
          .filter((v) => failed.includes(v.id))
          .map((v) => v.name)
          .slice(0, 3)
          .join("、");
        const count = failed.length;
        toast.add({
          type: "error",
          title: t`有 ${count} 个音色未能分析（${names}）。请检查录音长度、清晰度和模型状态。`,
        });
      } else {
        toast.add({ type: "success", title: t`听感分析已完成` });
      }
    } catch {
      toast.add({
        type: "error",
        title: t`本地分析未完成，请重试。`,
      });
    } finally {
      await library.refresh();
      setAnalyzing(false);
    }
  }

  const [savingPermission, setSavingPermission] = useState(false);
  const permission = library.personal_casting?.find(
    (item) => item.id === detail,
  );
  async function changePermission(mode: PersonalCasting) {
    if (!permission) return;
    setSavingPermission(true);
    try {
      await commands.setPersonalCasting({ ...permission, mode });
      await library.refresh(true);
    } catch {
      toast.add({
        type: "error",
        title: t`无法确认自动配音权限，请刷新音色库。`,
      });
      await library.refresh();
    } finally {
      setSavingPermission(false);
    }
  }
  const voice = library.voices.find((item) => item.id === detail);
  const playingVoiceId =
    quickPlay && player.playingId === quickPlay.audioId
      ? quickPlay.voiceId
      : null;

  function handleQuickPlay(voiceId: string) {
    const target = library.voices.find((item) => item.id === voiceId);
    if (!target || quickLoadingId === voiceId) return;
    const request = ++quickRequest.current;
    if (playingVoiceId === voiceId) {
      setQuickLoadingId(null);
      void player.stop();
      return;
    }
    setQuickLoadingId(voiceId);
    void (async () => {
      try {
        await player.playReference(
          target.id,
          target.name,
          target.transcript,
          (audioId) => {
            setQuickPlay({ voiceId: target.id, audioId });
          },
        );
      } catch {
        if (request !== quickRequest.current) return;
        toast.add({
          type: "error",
          title: t`无法读取原始录音，请检查音色文件是否仍可访问后重试。`,
        });
      } finally {
        if (request === quickRequest.current) setQuickLoadingId(null);
      }
    })();
  }
  const batchExport = transfers.exportAttempt?.scope === null;
  const attachedExport =
    batchExport || (voice && transfers.exportAttempt?.scope === voice.id)
      ? transfers.exportAttempt?.taskId
      : null;
  const hasDetachedExport = transfers.tasks.some(
    (task) => task.kind === "Export" && task.id !== attachedExport,
  );
  const importedDate = (seconds: number | null) => {
    if (seconds === null || !Number.isFinite(seconds)) return null;
    const value = new Date(seconds * 1000);
    return Number.isNaN(value.getTime())
      ? null
      : value.toLocaleDateString(i18n.locale);
  };
  const initialLoading = library.loading && !library.hasSnapshot;
  const loadingLabel = t`正在读取音色库…`;
  const errorTitle = t`无法读取音色库`;
  const retry = (
    <Button variant="outline" onClick={() => void library.refresh()}>
      <Trans comment="重新读取真实音色库">重试</Trans>
    </Button>
  );
  let content: ReactNode;
  if (!library.desktop) {
    content = (
      <AppState
        kind="unavailable"
        title={<Trans>请在桌面应用中打开音色库</Trans>}
        description={
          <Trans>浏览器仅提供界面预览，不读取或修改真实音色资产。</Trans>
        }
      />
    );
  } else if (initialLoading) {
    content = <VoiceLibraryRows view={view} items={[]} loading />;
  } else if (library.error && !library.hasSnapshot) {
    content = (
      <AppState
        kind="error"
        title={errorTitle}
        description={t(
          voiceFailureMessages[library.error.code] ??
            voiceFailureMessages.Unavailable,
        )}
        actions={retry}
      />
    );
  } else if (library.voices.length === 0) {
    content = (
      <AppState
        title={<Trans>还没有自己的音色</Trans>}
        description={<Trans>创建音色或导入已有音色包，即可跨工程使用。</Trans>}
      />
    );
  } else if (visible.length === 0) {
    content = (
      <AppState
        kind="search"
        title={<Trans>没有匹配的音色</Trans>}
        actions={
          <Button variant="ghost" onClick={() => setQuery("")}>
            <Trans comment="清除音色名称和描述搜索">清除搜索</Trans>
          </Button>
        }
      />
    );
  } else {
    content = (
      <Controller
        control={selection.control}
        name="ids"
        render={({ field }) => (
          <VoiceLibraryRows
            resetKey={query.trim()}
            items={visible.map((item) => ({
              ...item,
              description: [analysisText(item.analysis), item.description]
                .filter(Boolean)
                .join(" · "),
              source: item.source ? t`文字设计` : t`导入录音`,
              sourceDetail: importedDate(item.imported_at),
            }))}
            view={view}
            activeId={detail}
            playingId={playingVoiceId}
            loadingPlayId={quickLoadingId}
            onQuickPlay={handleQuickPlay}
            selected={new Set(field.value)}
            onOpen={setDetail}
            onSelect={(ids, checked) => {
              const next = new Set(field.value);
              for (const id of ids) {
                if (checked) next.add(id);
                else next.delete(id);
              }
              field.onChange([...next]);
            }}
          />
        )}
      />
    );
  }
  return (
    <VoiceInspectorSplit
      activeId={voice?.id}
      inspector={
        voice ? (
          <VoiceInspector
            key={voice.id}
            title={voice.name}
            onClose={() => setDetail(null)}
          >
            {permission && (
              <div className="space-y-1 px-5 py-3 text-sm">
                <FieldLabel className="flex flex-wrap items-center justify-between gap-2">
                  <Trans>自动配音</Trans>
                  <NativeSelect
                    value={permission.mode}
                    disabled={
                      savingPermission || library.loading || !!library.error
                    }
                    onChange={(e) =>
                      void changePermission(e.target.value as PersonalCasting)
                    }
                  >
                    <option value="Off">
                      <Trans>不允许</Trans>
                    </option>
                    <option value="Unspecified">
                      <Trans>允许 · 未标性别</Trans>
                    </option>
                    <option value="Female">
                      <Trans>允许 · 女声</Trans>
                    </option>
                    <option value="Male">
                      <Trans>允许 · 男声</Trans>
                    </option>
                  </NativeSelect>
                </FieldLabel>
                <p className="text-xs text-muted-foreground">
                  <Trans>
                    本次运行期间对所有工程生效。关闭后保留已有绑定。
                  </Trans>
                </p>
              </div>
            )}
            <LibraryVoiceActions
              key={voice.id}
              voice={voice}
              operations={operations}
              draft={operations.draft(voice.id)}
              onDraftChange={(field, value, expected) =>
                operations.setDraft(voice.id, field, value, expected)
              }
              exportAction={
                <VoiceExportControl
                  transfers={transfers}
                  scope={voice.id}
                  ids={[voice.id]}
                  variant="outline"
                  label={t({
                    message: "导出音色包",
                    comment: "真实详情单音色导出，复用批量 API",
                  })}
                />
              }
              onChanged={() => library.refresh(true)}
              onReconciled={(inventory) => {
                library.acceptInventory(inventory);
                setDetail(null);
              }}
              onDeleted={(name) => {
                operations.clearDraft(voice.id);
                setDetail(null);
                // 音色随详情一起从列表消失，删除结果由顶部短暂提示回执。
                toast.add({ type: "success", title: t`已删除音色「${name}」` });
                setDeletionCount((count) => count + 1);
                selection.setValue(
                  "ids",
                  selection.getValues("ids").filter((id) => id !== voice.id),
                );
              }}
            />
          </VoiceInspector>
        ) : null
      }
    >
      <ListPage>
        <ListToolbar
          leading={
            <SearchInput
              ref={searchInput}
              className="w-44 max-w-full @min-[34rem]/list:w-64"
              aria-label={t({
                comment: "真实音色库搜索框",
                message: "搜索我的音色",
              })}
              placeholder={t({ message: "搜索名称或描述…" })}
              value={query}
              onValueChange={setQuery}
            />
          }
          trailing={
            <>
              {library.loading && library.hasSnapshot && (
                <ListRefreshing label={loadingLabel} />
              )}
              {/* 已选数量只在这里出现一次，紧邻导出操作。 */}
              {initialLoading || library.voices.length > 0 ? (
                <>
                  {selectedIds.length > 0 ? (
                    <span className="flex min-h-7 items-center text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                      <Plural
                        value={selectedIds.length}
                        other="已选择 # 个音色"
                      />
                    </span>
                  ) : null}
                  {missingModel && !analyzing && (
                    <Link
                      className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                      to="/models"
                      search={{ model: `voice-analysis/${missingModel}` }}
                    >
                      {missingModel === "speaker-ecapa" ? (
                        <Trans>获取声线模型</Trans>
                      ) : missingModel === "speaker-centers" ? (
                        <Trans>获取真人特征库</Trans>
                      ) : missingModel === "speaker-age" ? (
                        <Trans>获取年龄模型</Trans>
                      ) : (
                        <Trans>获取性别模型</Trans>
                      )}
                    </Link>
                  )}
                  {(pendingAnalysis.length > 0 || analyzing) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={analyzing}
                      onClick={() => void analyze()}
                    >
                      {analyzing ? (
                        <Trans>正在分析音色…</Trans>
                      ) : (
                        <Trans>分析音色</Trans>
                      )}
                    </Button>
                  )}
                  {(initialLoading ||
                    visible.some((item) => !selected.has(item.id))) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={initialLoading}
                      onClick={() =>
                        selection.setValue("ids", [
                          ...new Set([
                            ...selection.getValues("ids"),
                            ...visible.map((item) => item.id),
                          ]),
                        ])
                      }
                    >
                      <Trans comment="只选择当前搜索结果中的全部音色">
                        全选搜索结果
                      </Trans>
                    </Button>
                  )}
                  {selectedIds.length > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => selection.setValue("ids", [])}
                    >
                      <Trans comment="清空真实音色库导出选择">取消全选</Trans>
                    </Button>
                  ) : null}
                  {(selectedIds.length > 0 || batchExport) && (
                    // 固定 32 px 高、按钮距顶 2 px：导出状态文字在按钮下方换行时
                    // 控件变高，按钮仍停在原位。
                    <div className="min-h-8 pt-0.5">
                      <VoiceExportControl
                        transfers={transfers}
                        scope={null}
                        ids={selectedIds}
                        label={t({
                          message: "导出所选音色",
                          comment: "将选中的真实音色保存到一个包",
                        })}
                      />
                    </div>
                  )}
                </>
              ) : null}
              {viewControl}
            </>
          }
        />
        <VoiceTransferTasks
          transfers={transfers}
          nonExportOnly
          onPreview={onImport}
        />
        {operations.unknownIds().map((id) => {
          const target = library.voices.find((item) => item.id === id);
          const label = target?.name ?? id;
          return (
            <div
              key={id}
              role="status"
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <span>
                {operations.unknownEdit(id)?.phase === "read" ? (
                  <Trans>音色「{label}」的修改已确认，待读取当前音色。</Trans>
                ) : (
                  <Trans>音色「{label}」的修改尚未确认。</Trans>
                )}
              </span>
              {target ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setDetail(id)}
                >
                  <Trans>查看音色，在管理音色中核对</Trans>
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={missingRecovery === id}
                  onClick={() => {
                    setMissingRecovery(id);
                    setMissingRecoveryFailed(null);
                    void commands
                      .listLibraryVoices()
                      .then((inventory) => {
                        if (
                          inventory.diagnostics.some(
                            (diagnostic) => diagnostic.id === id,
                          )
                        )
                          throw new Error("voice_unavailable");
                        if (!inventory.voices.some((item) => item.id === id)) {
                          operations.abandonUnknown(id);
                          operations.clearDraft(id);
                        }
                        library.acceptInventory(inventory);
                      })
                      .catch(() => setMissingRecoveryFailed(id))
                      .finally(() => setMissingRecovery(null));
                  }}
                >
                  <Trans>重新读取并放弃此音色草稿</Trans>
                </Button>
              )}
              {missingRecoveryFailed === id && (
                <span role="alert">
                  <Trans>无法确认音色状态，请重试。</Trans>
                </span>
              )}
            </div>
          );
        })}
        {library.error && library.hasSnapshot && (
          <ListRefreshError message={errorTitle} action={retry} />
        )}
        <ListResults loadingLabel={initialLoading ? loadingLabel : undefined}>
          {content}
        </ListResults>
        {hasDetachedExport && (
          <div className="flex">
            <AuxiliaryDialog
              title={
                <Trans comment="查看未显示在音色导出按钮上的任务">
                  导出任务
                </Trans>
              }
            >
              <VoiceTransferTasks
                transfers={transfers}
                exportOnly
                excludeId={attachedExport}
              />
            </AuxiliaryDialog>
          </div>
        )}
        {library.diagnostics.map((diagnostic) => (
          <p
            key={diagnostic.id}
            role="alert"
            className="text-sm text-destructive"
          >
            {diagnostic.id} · {t(voiceFailureMessages[diagnostic.error.code])}
          </p>
        ))}
      </ListPage>
    </VoiceInspectorSplit>
  );
}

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
  ChevronDownIcon,
  DownloadIcon,
  SquareCheckIcon,
} from "@/components/icons";
import {
  ListPage,
  ListRefreshError,
  ListRefreshing,
  ListResults,
  ListToolbar,
  type ListView,
} from "@/components/resource-list";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldLabel } from "@/components/ui/field";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import { useVoiceLibrary } from "@/hooks/use-voice-library";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import { commands, type PersonalCasting } from "@/lib/bindings";
import type { SavedClone } from "@/lib/clone-application";
import { useDesktopSession } from "@/lib/desktop-session";
import {
  analysisCapability,
  type ModelEntry,
  modelId,
  resourceLabel,
} from "@/lib/models";
import { auditionIdentity, clearAuditionDraft } from "@/lib/studio-operations";
import { VoiceEditOperations } from "@/lib/voice-edit-operations";
import { voiceFailureMessages } from "@/lib/voice-messages";
import {
  type VoiceOriginFilter,
  voiceMatchesOriginFilter,
  voiceOriginLabel,
  voiceOriginSearchText,
} from "@/lib/voice-origin";
import { SavedCloneActions } from "./clone-application";
import { LibraryVoiceActions } from "./library-voice-actions";
import { InlineVoiceNameEditor } from "./library-voice-editor";
import { ReferenceVersions } from "./reference-versions";
import { useVoiceAnalysisText } from "./voice-analysis";
import { VoiceExportControl } from "./voice-export-control";
import { VoiceInspector, VoiceInspectorSplit } from "./voice-inspector";
import { VoiceItemMenu } from "./voice-item-menu";
import { VoiceLibraryRows } from "./voice-library-rows";
import { useVoicePlayer } from "./voice-player";
import { VoiceTransferTasks } from "./voice-transfer-tasks";

function AnalysisModelLinks({ entries }: { entries: ModelEntry[] }) {
  const { t } = useLingui();
  const label = (entry: ModelEntry) =>
    `${t(analysisCapability(entry))} · ${t(resourceLabel(entry.resource))}`;
  if (!entries.length) return null;
  if (entries.length === 1) {
    return (
      <Link
        className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
        to="/models"
        search={{ model: modelId(entries[0]) }}
      >
        {label(entries[0])}
      </Link>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />}>
        <Trans>分析模型</Trans>
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {entries.map((entry) => (
          <DropdownMenuItem
            key={entry.model}
            render={<Link to="/models" search={{ model: modelId(entry) }} />}
          >
            {label(entry)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function VoiceLibraryPanel({
  transfers,
  view = "table",
  viewControl,
  focusVoiceId,
  onFocusHandled,
  onImport,
  onOpenOfficialCatalog,
}: {
  transfers: VoiceTransfers;
  view?: ListView;
  viewControl?: ReactNode;
  /** 从官方目录等外部入口跳转时，自动打开指定本地音色的检查器。 */
  focusVoiceId?: string | null;
  onFocusHandled?: () => void;
  /** 任务面板里「预览导入结果」的入口，由页面打开导入对话框。 */
  onImport: () => void;
  /** 打开官方音色目录弹窗。 */
  onOpenOfficialCatalog: () => void;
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
  const analysisText = useVoiceAnalysisText();
  const [analyzing, setAnalyzing] = useState(false);
  const studio = useVoiceStudio();
  const auditions = useStudioOperations();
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
  const [originFilter, setOriginFilter] = useState<VoiceOriginFilter>("all");
  const [selecting, setSelecting] = useState(false);
  const selection = useForm<{ ids: string[] }>({ defaultValues: { ids: [] } });
  const selected = new Set(selection.watch("ids"));
  const [saved, setSaved] = useState(
    () => workspace("voices").savedClone as SavedClone | undefined,
  );
  const [detail, setDetail] = useState<string | null>(saved?.voiceId ?? null);
  useEffect(() => {
    if (!saved) return;
    if (workspace("voices").savedClone === saved)
      delete workspace("voices").savedClone;
    if (detail !== saved.voiceId) setSaved(undefined);
  }, [detail, saved, workspace]);
  const [cloneExportId, setCloneExportId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [referencedByVoice, setReferencedByVoice] = useState<{
    voiceId: string;
    references: { projectId: string; projectTitle: string }[];
  } | null>(null);
  const [deleteFeedbackByVoice, setDeleteFeedbackByVoice] = useState<{
    voiceId: string;
    status: "deleting" | "cancelled" | "delete-error";
  } | null>(null);
  const [deletionCount, setDeletionCount] = useState(0);
  const [quickPlay, setQuickPlay] = useState<{
    voiceId: string;
    audioId: string;
  } | null>(null);
  const quickRequest = useRef(0);
  const [quickLoadingId, setQuickLoadingId] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!focusVoiceId) return;
    selection.setValue("ids", []);
    setSelecting(false);
    setDetail(focusVoiceId);
    setOriginFilter("all");
    setQuery("");
    onFocusHandled?.();
  }, [focusVoiceId, onFocusHandled, selection]);

  useEffect(() => {
    if (!selecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        setSelecting(false);
        selection.setValue("ids", []);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selecting, selection]);

  useEffect(() => {
    if (!deletionCount) return;
    const frame = requestAnimationFrame(() => searchInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [deletionCount]);

  const [missingRecovery, setMissingRecovery] = useState<string | null>(null);
  const [missingRecoveryFailed, setMissingRecoveryFailed] = useState<
    string | null
  >(null);

  const needle = query.trim().toLocaleLowerCase(i18n.locale);
  const visible = library.voices.filter((voice) => {
    if (!voiceMatchesOriginFilter(voice, originFilter)) return false;
    if (!needle) return true;
    return `${voice.name} ${voice.description ?? ""} ${analysisText(voice.analysis)} ${voiceOriginSearchText(voice.origin, i18n)}`
      .toLocaleLowerCase(i18n.locale)
      .includes(needle);
  });
  const selectedVoices = library.voices.filter((v) => selected.has(v.id));
  const selectedIds = selectedVoices.map((voice) => voice.id);
  const catalog = useModelResources("analysis");
  const classifiers = catalog.entries.filter(
    (entry) =>
      entry.backend === "voice-analysis" && entry.available_devices.length,
  );
  const ready = (model: string) =>
    catalog.hasSnapshot && !catalog.error
      ? classifiers.some(
          (entry) => entry.model === model && entry.resource === "Ready",
        )
      : library.analysis_models?.includes(model);
  const hasGender = ready("speaker-gender");
  const hasAge = ready("speaker-age");
  const compareReady = ready("speaker-ecapa") && ready("speaker-centers");
  const pendingAnalysis = selectedVoices
    .filter(
      ({ analysis }) =>
        !analysis ||
        (hasGender && !analysis.gender_checked) ||
        (hasAge && !analysis.age_checked) ||
        (compareReady && !analysis.ecapa_v1),
    )
    .map((v) => v.id);
  const missingModels = classifiers.filter(({ model, resource }) => {
    if (resource === "Ready") return false;
    return selectedVoices.some(({ analysis }) => {
      switch (model) {
        case "speaker-age":
          return !analysis?.age_checked;
        case "speaker-gender":
          return !analysis?.gender_checked;
        case "speaker-ecapa":
        case "speaker-centers":
          return !analysis?.ecapa_v1;
        default:
          return false;
      }
    });
  });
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

  function startRename(voiceId: string) {
    const target = library.voices.find((item) => item.id === voiceId);
    if (!target) return;
    setSelecting(false);
    setDetail(voiceId);
    setRenameDraft(operations.draft(voiceId)?.name ?? target.name);
    setRenamingId(voiceId);
  }

  function cancelRename(voiceId: string) {
    operations.setDraft(voiceId, "name", null);
    setRenamingId(null);
  }

  function saveRename(voiceId: string) {
    const target = library.voices.find((item) => item.id === voiceId);
    if (!target) return;
    const nextName = renameDraft.trim();
    if (!nextName || nextName === target.name) {
      cancelRename(voiceId);
      return;
    }
    void operations
      .run(voiceId, () =>
        studio.run(async () => {
          const operationId = crypto.randomUUID();
          try {
            await commands.renameLibraryVoice(voiceId, nextName, operationId);
          } catch {
            operations.markUnknown(voiceId, {
              field: "name",
              value: nextName,
              draft: renameDraft,
              operationId,
              phase: "write",
            });
            setRenamingId(null);
            return;
          }
          operations.setDraft(voiceId, "name", null, renameDraft);
          setRenamingId(null);
          try {
            await library.refresh(true);
          } catch {
            operations.markUnknown(voiceId, {
              field: "name",
              value: nextName,
              draft: renameDraft,
              operationId,
              phase: "read",
            });
          }
        }),
      )
      .catch(() => {});
  }

  const cloneExport = library.voices.find(
    (item) => item.id === cloneExportId && item.origin.kind === "imported",
  );
  const exportName = cloneExport?.name ?? "";

  function requestSingleExport(voiceId: string) {
    const target = library.voices.find((item) => item.id === voiceId);
    if (!target) return;
    if (target.origin.kind === "imported") setCloneExportId(voiceId);
    else exportSingleVoice(voiceId);
  }

  function exportSingleVoice(voiceId: string) {
    setDetail(voiceId);
    void transfers.startExport(voiceId, [voiceId]);
  }

  function deleteVoice(voiceId: string) {
    const target = library.voices.find((item) => item.id === voiceId);
    if (!target) return;
    const auditionKey = auditionIdentity({ kind: "library", id: voiceId });
    if (auditions.entries.has(auditionKey)) return;
    void operations
      .run(voiceId, () =>
        studio.run(async () => {
          setDeleteFeedbackByVoice({ voiceId, status: "deleting" });
          setReferencedByVoice((current) =>
            current?.voiceId === voiceId ? null : current,
          );
          try {
            await player.stop();
            if (!(await commands.deleteLibraryVoice(voiceId))) {
              setDeleteFeedbackByVoice({ voiceId, status: "cancelled" });
              return;
            }
          } catch (cause) {
            const block = cause as { kind?: string; references?: unknown };
            if (
              block?.kind === "referenced" &&
              Array.isArray(block.references)
            ) {
              setDetail(voiceId);
              setReferencedByVoice({
                voiceId,
                references: (
                  block.references as {
                    projectId: string;
                    projectTitle: string;
                  }[]
                ).map((reference) => ({
                  projectId: reference.projectId,
                  projectTitle: reference.projectTitle,
                })),
              });
              setDeleteFeedbackByVoice(null);
            } else {
              setDetail(voiceId);
              setDeleteFeedbackByVoice({ voiceId, status: "delete-error" });
            }
            return;
          }
          setDeleteFeedbackByVoice(null);
          clearAuditionDraft(workspace("voices"), auditions, auditionKey);
          operations.clearDraft(voiceId);
          setDetail((current) => (current === voiceId ? null : current));
          setRenamingId((current) => (current === voiceId ? null : current));
          const name = target.name;
          toast.add({
            type: "success",
            title: t`已删除音色「${name}」`,
          });
          setDeletionCount((count) => count + 1);
          selection.setValue(
            "ids",
            selection.getValues("ids").filter((id) => id !== voiceId),
          );
          await library.refresh(true);
        }),
      )
      .catch(() => {});
  }

  function isVoiceBusy(voiceId: string) {
    const auditionKey = auditionIdentity({ kind: "library", id: voiceId });
    return (
      studio.pending ||
      operations.isPending(voiceId) ||
      !!operations.unknownEdit(voiceId) ||
      auditions.entries.has(auditionKey) ||
      !studio.desktop
    );
  }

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
  const singleExportForDetail =
    !!voice && transfers.exportAttempt?.scope === voice.id;
  const attachedExport =
    batchExport || singleExportForDetail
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
  const originFilterLabels: Record<VoiceOriginFilter, string> = {
    all: t`全部来源`,
    official: t`官方音色`,
    personal: t`个人音色`,
  };
  const permissionLabels: Record<PersonalCasting, string> = {
    Off: t`不允许`,
    Unspecified: t`允许 · 未标性别`,
    Female: t`允许 · 女声`,
    Male: t`允许 · 男声`,
  };
  const hasFilter = query.trim().length > 0 || originFilter !== "all";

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
        title={<Trans>音色库还是空的</Trans>}
        description={
          <Trans>
            下载官方音色、导入已有音色包或自行创建，即可跨工程复用。
          </Trans>
        }
        actions={
          <Button variant="outline" onClick={onOpenOfficialCatalog}>
            <DownloadIcon data-icon="inline-start" />
            <Trans>获取官方音色</Trans>
          </Button>
        }
      />
    );
  } else if (visible.length === 0) {
    content = (
      <AppState
        kind="search"
        title={<Trans>没有匹配的音色</Trans>}
        actions={
          hasFilter ? (
            <Button
              variant="ghost"
              onClick={() => {
                setQuery("");
                setOriginFilter("all");
              }}
            >
              <Trans comment="清除音色搜索和来源筛选">清除筛选</Trans>
            </Button>
          ) : null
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
            resetKey={`${query.trim()}:${originFilter}`}
            items={visible.map((item) => ({
              ...item,
              description: [analysisText(item.analysis), item.description]
                .filter(Boolean)
                .join(" · "),
              source: voiceOriginLabel(item.origin, i18n),
              sourceDetail: importedDate(item.imported_at),
            }))}
            view={view}
            activeId={detail}
            playingId={playingVoiceId}
            loadingPlayId={quickLoadingId}
            onQuickPlay={handleQuickPlay}
            selected={selecting ? new Set(field.value) : undefined}
            onOpen={(id) => {
              setRenamingId(null);
              setDetail(id);
            }}
            onSelect={
              selecting
                ? (ids, checked) => {
                    const next = new Set(field.value);
                    for (const id of ids) {
                      if (checked) next.add(id);
                      else next.delete(id);
                    }
                    field.onChange([...next]);
                  }
                : undefined
            }
            itemActions={{
              onRename: startRename,
              onExport: requestSingleExport,
              onDelete: deleteVoice,
              busy: isVoiceBusy,
              exportBusy: transfers.busy || !transfers.desktop,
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
            titleContent={
              renamingId === voice.id ? (
                <InlineVoiceNameEditor
                  name={renameDraft}
                  savedName={voice.name}
                  busy={isVoiceBusy(voice.id)}
                  onNameChange={(nextName) => {
                    setRenameDraft(nextName);
                    operations.setDraft(
                      voice.id,
                      "name",
                      nextName === voice.name ? null : nextName,
                    );
                  }}
                  onSave={() => saveRename(voice.id)}
                  onCancel={() => cancelRename(voice.id)}
                />
              ) : undefined
            }
            actions={
              renamingId === voice.id ? undefined : (
                <>
                  {voice.origin.kind === "imported" && (
                    <ReferenceVersions
                      voice={voice}
                      studio={studio}
                      transfers={transfers}
                      disabled={isVoiceBusy(voice.id) || savingPermission}
                      onChanged={() => void library.refresh()}
                    />
                  )}
                  <VoiceItemMenu
                    voiceName={voice.name}
                    busy={isVoiceBusy(voice.id)}
                    exportBusy={transfers.busy || !transfers.desktop}
                    onRename={() => startRename(voice.id)}
                    onExport={() => requestSingleExport(voice.id)}
                    onDelete={() => deleteVoice(voice.id)}
                  />
                </>
              )
            }
            onClose={() => {
              setRenamingId(null);
              setDetail(null);
            }}
          >
            {saved?.voiceId === voice.id && (
              <SavedCloneActions
                voiceId={saved.voiceId}
                origin={saved.origin}
                unheard={saved.unheard}
              />
            )}
            {permission && (
              <div className="space-y-1.5 border-b border-border px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldLabel htmlFor="personal-casting-select">
                    <Trans>自动配音</Trans>
                  </FieldLabel>
                  <Select
                    value={permission.mode}
                    disabled={
                      savingPermission || library.loading || !!library.error
                    }
                    onValueChange={(value) => {
                      if (value)
                        void changePermission(value as PersonalCasting);
                    }}
                  >
                    <SelectTrigger
                      id="personal-casting-select"
                      size="sm"
                      aria-label={t`自动配音`}
                      className="w-40"
                    >
                      <SelectValue>
                        {permissionLabels[permission.mode]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(["Off", "Unspecified", "Female", "Male"] as const).map(
                        (mode) => (
                          <SelectItem key={mode} value={mode}>
                            {permissionLabels[mode]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </div>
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
              exportFeedback={
                singleExportForDetail ? (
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
                ) : null
              }
              referenced={
                referencedByVoice?.voiceId === voice.id
                  ? referencedByVoice.references
                  : []
              }
              deleteFeedback={
                deleteFeedbackByVoice?.voiceId === voice.id
                  ? deleteFeedbackByVoice.status
                  : null
              }
              onChanged={() => library.refresh(true)}
              onReconciled={(inventory) => {
                library.acceptInventory(inventory);
                setDetail(null);
              }}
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
                ref={searchInput}
                className="w-44 max-w-full @min-[34rem]/list:w-64"
                aria-label={t({
                  comment: "真实音色库搜索框",
                  message: "搜索音色库",
                })}
                placeholder={t({ message: "搜索名称、描述或来源…" })}
                value={query}
                onValueChange={setQuery}
              />
              <Select
                value={originFilter}
                onValueChange={(value) =>
                  setOriginFilter((value as VoiceOriginFilter) ?? "all")
                }
              >
                <SelectTrigger className="w-32" aria-label={t`按来源筛选音色`}>
                  <SelectValue>{originFilterLabels[originFilter]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    <Trans>全部来源</Trans>
                  </SelectItem>
                  <SelectItem value="official">
                    <Trans>官方音色</Trans>
                  </SelectItem>
                  <SelectItem value="personal">
                    <Trans>个人音色</Trans>
                  </SelectItem>
                </SelectContent>
              </Select>
            </>
          }
          trailing={
            <>
              {library.loading && library.hasSnapshot && (
                <ListRefreshing label={loadingLabel} />
              )}
              {selecting ? (
                <>
                  {!analyzing && !catalog.error && (
                    <AnalysisModelLinks entries={missingModels} />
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
                  {visible.some((item) => !selected.has(item.id)) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        selection.setValue("ids", [
                          ...new Set([
                            ...selection.getValues("ids"),
                            ...visible.map((item) => item.id),
                          ]),
                        ])
                      }
                    >
                      {hasFilter ? (
                        <Trans comment="只选择当前筛选结果中的全部音色">
                          全选筛选结果
                        </Trans>
                      ) : (
                        <Trans comment="选中当前音色库全部音色">全选</Trans>
                      )}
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
                  {selectedIds.length > 0 ? (
                    <span className="flex min-h-7 items-center text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                      <Plural
                        value={selectedIds.length}
                        other="已选择 # 个音色"
                      />
                    </span>
                  ) : null}
                  {(selectedIds.length > 0 || batchExport) && (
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
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelecting(false);
                      selection.setValue("ids", []);
                    }}
                  >
                    <Trans comment="退出音色库批量选择模式">完成</Trans>
                  </Button>
                </>
              ) : (
                <>
                  {batchExport && (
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
                  {(initialLoading || library.voices.length > 0) && (
                    <Button
                      disabled={initialLoading}
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setDetail(null);
                        setRenamingId(null);
                        setSelecting(true);
                      }}
                    >
                      <SquareCheckIcon data-icon="inline-start" />
                      <Trans comment="进入音色库批量选择模式">选择</Trans>
                    </Button>
                  )}
                </>
              )}
              {viewControl}
            </>
          }
        />
        {selecting &&
          selectedVoices.some((item) => item.origin.kind === "imported") && (
            <p className="text-xs text-muted-foreground">
              <Trans>
                批量导出只包含每个音色的初始录音和转写。其他版本请在音色详情中单独导出。
              </Trans>
            </p>
          )}
        <AlertDialog
          open={!!cloneExport}
          onOpenChange={(open) => {
            if (!open) setCloneExportId(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="wrap-anywhere">
                <Trans>导出「{exportName}」的初始录音？</Trans>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <Trans>
                  音色菜单只导出初始录音和转写。其他录音请在「参考版本」中单独导出。
                </Trans>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                <Trans>取消</Trans>
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={
                  !cloneExport || transfers.busy || isVoiceBusy(cloneExport.id)
                }
                onClick={() => {
                  if (!cloneExport) return;
                  setCloneExportId(null);
                  exportSingleVoice(cloneExport.id);
                }}
              >
                <Trans>确认导出</Trans>
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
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
                  <Trans>查看音色并核对</Trans>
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

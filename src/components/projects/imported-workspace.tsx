import { Trans, useLingui } from "@lingui/react/macro";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useNavigate } from "@tanstack/react-router";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { ActionFeedback } from "@/components/action-feedback";
import { BoundaryEditor } from "@/components/analysis/boundary-editor";
import {
  ManualAttributionDialog,
  type ManualAttributionRequest,
} from "@/components/analysis/manual-attribution-dialog";
import { VersionHistory } from "@/components/analysis/version-history";
import { AgentWorkspace } from "@/components/assistant-ui/thread/agent-workspace";
import { SessionPalette } from "@/components/assistant-ui/thread/session-palette";
import { StructureRecovery } from "@/components/chapter-structure/recovery";
import {
  AiChatIcon,
  AiDocumentScanIcon,
  AiVoiceIcon,
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FileSplitIcon,
  HeadphonesIcon,
  HistoryIcon,
  SlidersHorizontalIcon,
  UsersRoundIcon,
  UserVoiceIcon,
} from "@/components/icons";
import { ListeningBatchBanner } from "@/components/listening/batch-progress";
import { PanelResizeHandle } from "@/components/panel-resize-handle";
import { BindingRecovery } from "@/components/projects/binding-recovery";
import { ChapterAudioSettings } from "@/components/projects/chapter-audio-settings";
import { ChapterAudioTrack } from "@/components/projects/chapter-audio-track";
import { ChapterCleanupReview } from "@/components/projects/chapter-cleanup-review";
import { ChapterDirectory } from "@/components/projects/chapter-directory";
import { ChapterGenerationCheck } from "@/components/projects/chapter-generation-check";
import {
  type ChapterBoundaryRequest,
  ChapterStructureConfirm,
} from "@/components/projects/chapter-structure-confirm";
import { ChapterVoicePanel } from "@/components/projects/chapter-voice-panel";
import { CharacterCenter } from "@/components/projects/character-center";
import {
  SourceActions,
  useSourceActions,
} from "@/components/projects/source-actions";
import { SplitProposal } from "@/components/projects/split-proposal";
import { StructureActions } from "@/components/projects/structure-actions";
import { useChapterCleanup } from "@/components/projects/use-chapter-cleanup";
import { usePauseNavigationGuard } from "@/components/projects/use-pause-navigation-guard";
import { useWorkspaceAssistant } from "@/components/projects/use-workspace-assistant";
import { useWorkspaceChapterAudio } from "@/components/projects/use-workspace-chapter-audio";
import {
  useReadingHandoff,
  useWorkspaceReading,
} from "@/components/projects/use-workspace-reading";
import { VirtualSourceReader } from "@/components/projects/virtual-source-reader";
import { useWorkspaceMode } from "@/components/projects/workspace-mode";
import {
  useWorkspaceReadFailure,
  type WorkspaceFeedbackSurface,
  WorkspaceReadFailure,
} from "@/components/projects/workspace-read-failure";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useWorkspaceChrome } from "@/components/workspace-chrome";
import { useAnalysisProgress } from "@/hooks/use-analysis-progress";
import { useChapterAnalysis } from "@/hooks/use-chapter-analysis";
import { useChapterAnalysisIssues } from "@/hooks/use-chapter-analysis-issues";
import { useChapterListening } from "@/hooks/use-chapter-listening";
import { useChapterNarrationStyles } from "@/hooks/use-chapter-narration-styles";
import {
  type QueueWorkspace,
  usePlaybackQueue,
} from "@/hooks/use-playback-queue";
import { useSegmentEditDrafts } from "@/hooks/use-segment-edit-drafts";
import { activeRun } from "@/lib/ai";
import {
  type AnalysisSnapshot,
  type ChapterAudioRunView_Serialize as AudioTaskTarget,
  type ByteRange,
  type ChapterAudioMode,
  commands,
  type LocalProjectSnapshot_Serialize,
  type ResultReference,
  type Segment,
  type SelectionAttributionTarget,
} from "@/lib/bindings";
import { CandidateOperationRegistry } from "@/lib/candidate-operations";
import { useDesktopSession, useWorkspaceState } from "@/lib/desktop-session";
import { appHotkeys } from "@/lib/hotkeys";
import {
  chapterAtByte,
  chapterLineIndex,
} from "@/lib/projects/chapter-reading";
import type { SelectionAttributionSuggestion } from "@/lib/projects/selection-attribution";
import { structureOperations } from "@/lib/structure-operation";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { cn } from "@/lib/utils";
import { useWorkspaceReader } from "@/lib/workspace/reader";
import { BookModeGuideDialog } from "./book-mode-guide-dialog";
import { ChapterInspector } from "./chapter-inspector";
import { ChapterRecoveryNotices } from "./chapter-recovery-notices";
import { PanelToggleIcon } from "./panel-toggle-icon";
import { useWorkspaceAudioDialogs } from "./use-workspace-audio-dialogs";
import { useWorkspacePaneGeometry } from "./use-workspace-pane-geometry";
import { useWorkspacePanes } from "./use-workspace-panes";
import {
  type AssistantReference,
  WorkspaceAssistantComposer,
} from "./workspace-assistant-composer";
import { WorkspaceSourceLine } from "./workspace-source-line";

function IconAction({
  label,
  children,
  onClick,
  disabled,
  expanded,
  controls,
  hint,
  buttonRef,
  onPointerDown,
}: {
  label: string;
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  expanded?: boolean;
  controls?: string;
  hint?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
  onPointerDown?: React.PointerEventHandler<HTMLButtonElement>;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            ref={buttonRef}
            aria-label={label}
            aria-expanded={expanded}
            aria-controls={controls}
            disabled={disabled}
            onClick={onClick}
            onPointerDown={onPointerDown}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end">
        {hint ?? label}
      </TooltipContent>
    </Tooltip>
  );
}

export function ImportedWorkspace({
  project: initialProject,
  onChange,
  onAddSources = () => {},
}: {
  project: LocalProjectSnapshot_Serialize;
  onChange?: (next: LocalProjectSnapshot_Serialize) => void;
  onAddSources?: (returnFocusTo?: HTMLElement) => void;
}) {
  const [project, setProject] = useState(initialProject);
  useEffect(() => setProject(initialProject), [initialProject]);
  const { t } = useLingui();
  const navigate = useNavigate();
  const reader = useWorkspaceReader();
  const workspaceMounted = useRef(false);
  useEffect(() => {
    workspaceMounted.current = true;
    return () => {
      workspaceMounted.current = false;
    };
  }, []);
  const audioDialogHeading = useRef<HTMLHeadingElement>(null);
  const chapterAudioFooter = useRef<HTMLDivElement>(null);
  const { openSettings, workspace } = useDesktopSession();
  const structure = useMemo(
    () => structureOperations(workspace(project.id)),
    [project.id, workspace],
  );
  const structureOperation = useSyncExternalStore(
    structure.subscribe,
    structure.snapshot,
    structure.snapshot,
  );
  const cleanup = useChapterCleanup(project.id);
  const cleanupInspection =
    typeof cleanup.review === "object" ? cleanup.review : null;
  const cleanupOutdated =
    !!cleanupInspection && cleanupInspection.revision < project.revision;
  const cleanupTrigger = useRef<HTMLElement | null>(null);
  const inCleanupOperation =
    structureOperation?.request.kind === "edit" &&
    structureOperation.request.edit.kind === "chapter_cleanup";
  const chrome = useWorkspaceChrome();
  const mode = useWorkspaceMode();
  const visible = mode?.active ?? true;
  const inCharacterCenter = mode?.section === "characters";
  const [chapterId, setChapterIdValue] = useWorkspaceState(
    project.id,
    "chapterId",
    project.chapters[0].id,
  );
  const chapter =
    project.chapters.find((c) => c.id === chapterId) ?? project.chapters[0];
  const dialogs = useWorkspaceAudioDialogs(chapter.id, visible);
  const {
    activeAudioDialog,
    audioDialogTrigger,
    setAudioDialog,
    showAudioDialog,
    closeAudioDialogFor,
  } = dialogs;
  const {
    panelId,
    directoryButton,
    rightPanelButton,
    inspectorPanel,
    small,
    inspectorOpen,
    setInspectorOpen,
    setDirectoryOpen,
    directoryWidth,
    setDirectoryWidth,
    inspectorWidth,
    setInspectorWidth,
    panel,
    setPanel,
    setCharacterAssistantOpen,
    rightView,
    directoryVisible,
    directoryColumnOpen,
    assistantColumnOpen,
    rememberInspectorFocus,
    toggleDirectory,
    openAssistant,
    openChapterPanel,
    toggleRightPanel,
  } = useWorkspacePanes(
    project.id,
    visible,
    reader.readOnly,
    inCharacterCenter,
  );
  const inspectorTab = useRef<HTMLButtonElement>(null);
  const assistantTab = useRef<HTMLButtonElement>(null);
  const index = project.chapters.indexOf(chapter);
  const source = project.sources.find((s) => s.id === chapter.sourceId);
  const [display, setDisplay] = useWorkspaceState<"compact" | "original">(
    project.id,
    "analysisDisplay",
    "compact",
  );
  const [showLineNumbers, setShowLineNumbers] = useWorkspaceState(
    project.id,
    "showSourceLineNumbers",
    false,
  );
  const [readableWidth, setReadableWidth] = useWorkspaceState(
    project.id,
    "readableSourceWidth",
    true,
  );
  const [castReviewRunId, setCastReviewRunId] = useState<string | null>(null);
  const [castReviewRequest, setCastReviewRequest] = useState(0);
  const [editRequest, setEditRequest] = useState<{
    chapter: (typeof project.chapters)[number];
    onHandled: () => void;
  }>();
  const [splitReference, setSplitReference] = useState<ResultReference | null>(
    null,
  );
  const currentSplitReference = useRef(splitReference);
  currentSplitReference.current = splitReference;
  const [boundary, setBoundary] = useState<ChapterBoundaryRequest | null>(null);
  const boundaryProject = useRef(project);
  boundaryProject.current = project;
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const candidateOperations = useMemo(() => {
    const values = workspace(project.id);
    if (!(values.candidateOperations instanceof CandidateOperationRegistry))
      values.candidateOperations = new CandidateOperationRegistry();
    return values.candidateOperations as CandidateOperationRegistry;
  }, [project.id, workspace]);
  useSyncExternalStore(
    candidateOperations.subscribe,
    candidateOperations.snapshot,
    candidateOperations.snapshot,
  );
  const pendingCandidateOperations = Array.from(
    candidateOperations.entries.values(),
  );
  const [pauseContainer, setPauseContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const [pauseObject, setPauseObject] = useState<number | null>(null);
  const [analysisBoundary, setAnalysisBoundary] = useState<{
    chapterId: string;
    segment: Segment;
    snapshot: AnalysisSnapshot;
  } | null>(null);
  const showPauseInspector = useCallback(() => {
    setPanel("inspector");
    setInspectorOpen(true);
  }, [setInspectorOpen, setPanel]);
  const {
    afterPauseExit,
    pauseExitGuard,
    pauseOperationGuard,
    pauseDirtyGuard,
    boundaryOperationPending,
  } = usePauseNavigationGuard(project.id, showPauseInspector);
  const setChapterId = useCallback(
    (id: string) => {
      if (id !== chapterId) void afterPauseExit(() => setChapterIdValue(id));
    },
    [afterPauseExit, chapterId, setChapterIdValue],
  );
  const choosePause = useCallback(
    (index: number | null) => {
      const select = () => {
        setPauseObject(index);
        if (index != null) {
          setPanel("inspector");
          setInspectorOpen(true);
        }
      };
      if (index === pauseObject) {
        select();
        return Promise.resolve(true);
      }
      return afterPauseExit(select);
    },
    [afterPauseExit, pauseObject, setInspectorOpen, setPanel],
  );
  const [sourceFocus, setSourceFocus] = useState<{
    chapterId: string;
    segment: Segment | null;
    passage?: ByteRange;
  }>();
  const focused =
    sourceFocus?.chapterId === chapter.id ? sourceFocus : undefined;
  const selected = focused?.segment;
  const setSelected = useCallback(
    (segment: Segment | null, passage?: ByteRange) => {
      setSourceFocus(
        segment || passage
          ? { chapterId: chapter.id, segment, passage }
          : undefined,
      );
    },
    [chapter.id],
  );
  const [evidence, setEvidence] = useState<{
    chapterId: string;
    range: { start: number; end: number };
  } | null>(null);
  const { read, report, failure } = useWorkspaceReadFailure(
    project.id,
    chapter.id,
  );
  const locateFailure = t`无法定位这段原文。`;
  const analysisStarting = useRef(false);
  const pendingReanalysis = useRef<string | null>(null);
  const {
    viewport,
    reading,
    locatedLine,
    setLocatedLine,
    targetLine,
    targetOffset,
    reloadKey,
    jumpToLine,
  } = useWorkspaceReading(project.chapters, chapter);
  const analysis = useChapterAnalysis(project.id, chapter.id);
  const segmentEdits = useSegmentEditDrafts(project.id);
  const inspectedSegment =
    analysis.segments.find((segment) => segment.id === selected?.id) ??
    selected ??
    null;
  const attributionPending = !!(
    inspectedSegment &&
    segmentEdits.states[`${project.id}:${chapter.id}:${inspectedSegment.id}`]
      ?.draft
  );
  const pendingSegmentEdits = Object.values(segmentEdits.states).filter(
    (state) =>
      state.target && (state.status === "saving" || state.status === "failed"),
  );
  const snapshot = analysis.data?.snapshot ?? null;
  const currentAnalysis =
    snapshot?.binding.chapterId === chapter.id ? snapshot : null;
  const auditionRange =
    focused?.passage ??
    (!currentAnalysis?.stale ? inspectedSegment?.range : undefined);
  const analysisVersion = currentAnalysis?.stale
    ? null
    : currentAnalysis?.versionId;
  const [manualAttribution, setManualAttribution] =
    useWorkspaceState<ManualAttributionRequest | null>(
      project.id,
      `manual-attribution-request:${chapter.id}`,
      null,
    );
  const selectionRequest = useRef(0);
  async function assignSelection(
    range: ByteRange,
    suggestion?: SelectionAttributionSuggestion,
  ): Promise<void> {
    if (!currentAnalysis || currentAnalysis.stale || reader.readOnly) {
      if (suggestion)
        report("assistant", { message: t`原文或归属已变化，请重新选择原文。` });
      return;
    }
    const { binding: source, revision, versionId } = currentAnalysis;
    if (suggestion) {
      const target = suggestion.target;
      if (
        target.revision !== revision ||
        target.source.projectId !== source.projectId ||
        target.source.chapterId !== source.chapterId ||
        target.source.sourceId !== source.sourceId ||
        target.source.sha256 !== source.sha256 ||
        target.source.start !== source.start ||
        target.source.end !== source.end
      ) {
        report("assistant", { message: t`原文或归属已变化，请重新选择原文。` });
        return;
      }
    }
    if (range.start < source.start || range.end > source.end) return;
    const requestId = ++selectionRequest.current;
    const isCurrent = () =>
      workspaceMounted.current &&
      currentChapter.current === chapter.id &&
      selectionRequest.current === requestId;

    await read(
      "source",
      t`无法读取选区以编辑角色归属。`,
      async (current) => {
        const excerpt = await commands.chapterAnalysisExcerpt(
          project.id,
          chapter.id,
          range,
        );
        if (!current() || !excerpt.text.trim()) return;
        const existing = versionId
          ? await commands.chapterAnalysisSegments(
              project.id,
              versionId,
              range,
              null,
            )
          : null;
        if (!current()) return;
        const next: ManualAttributionRequest = {
          kind: "assign",
          suggestion,
          source,
          revision,
          range,
          text: excerpt.text,
          replacesAttribution:
            existing?.segments.some(
              (segment) => segment.kind !== "unassigned",
            ) ?? false,
        };
        setManualAttribution((open) =>
          open?.source.chapterId === chapter.id ? open : next,
        );
      },
      { relevant: isCurrent },
    );
  }

  const {
    audio,
    audioMode,
    modeConfigured,
    settings: bookSettings,
    settingsReady,
    inspectingOtherMode,
    setAudioMode,
    confirmAudioMode,
    setViewMode,
    playback,
    setPlayback,
    autoStyle,
    setAutoStyle,
    audioDevice,
    isMac,
    setAudioDevice,
    currentNarrator,
    player,
    returnTarget,
    returnToPlayback,
    clearReturn,
    segmentPlayback,
    openChapterAudioSettings,
    startChapterAudio,
  } = useWorkspaceChapterAudio({
    dialogs,
    project,
    chapterId: chapter.id,
    visible,
    readOnly: reader.readOnly,
    analysisVersion,
    analysisRevision: currentAnalysis?.revision,
    afterPauseExit,
    isCurrentChapter: () =>
      workspaceMounted.current && currentChapter.current === chapter.id,
  });
  const narrationStyles = useChapterNarrationStyles(
    project.id,
    chapter.id,
    !reader.readOnly,
    audio.mode,
  );
  const audioScope = useMemo(() => ({ mode: audio.mode }), [audio.mode]);
  const audioReads = {
    scope: audioScope,
    check: audio.check,
    refresh: audio.refresh,
  };
  const currentAudio = useRef(audioReads);
  currentAudio.current = audioReads;
  const sameAudioMode = () => currentAudio.current.scope === audioScope;
  const characters = analysis.data?.characters ?? [];
  const speakerColors = useMemo(
    () =>
      new Map(
        (analysis.data?.characters ?? []).map(({ id }) => {
          let hash = 0;
          for (let index = 0; index < id.length; index++) {
            hash = Math.imul(hash, 31) + id.charCodeAt(index);
          }
          return [id, (hash >>> 0) % 8];
        }),
      ),
    [analysis.data?.characters],
  );
  const assistant = useWorkspaceAssistant({
    project,
    chapterId: chapter.id,
    audition:
      !inCharacterCenter && source && auditionRange
        ? {
            source: {
              projectId: project.id,
              chapterId: chapter.id,
              sourceId: source.id,
              sha256: source.sha256,
              start: chapter.start,
              end: chapter.end,
            },
            range: auditionRange,
          }
        : undefined,
    readOnly: reader.readOnly,
    prepareRevision: async () => {
      const fresh = await reader.localProjectSnapshot(project.id);
      setProject(fresh);
      return fresh.revision;
    },
  });
  const { ai, selectedModel, needsModelConfirmation, requestUnavailable } =
    assistant;
  const currentSession = useRef(ai.sessionId);
  currentSession.current = ai.sessionId;
  const [references, setReferences] = useWorkspaceState<
    Record<string, AssistantReference>
  >(project.id, "assistantReferences", {});
  const [assistantDrafts, setAssistantDrafts] = useWorkspaceState<
    Record<string, string>
  >(project.id, "assistantDrafts", {});
  function changeAssistantDraft(value: string, expected?: string) {
    const id = ai.sessionId;
    setAssistantDrafts((current) =>
      expected !== undefined && current[id] !== expected
        ? current
        : { ...current, [id]: value },
    );
  }
  function referenceSelection(
    line: number,
    text: string,
    selection?: SelectionAttributionTarget,
  ) {
    setReferences((current) => ({
      ...current,
      [ai.sessionId]: { chapterId: chapter.id, line, text, selection },
    }));
    openAssistant();
  }
  const context = references[ai.sessionId];
  const contextTitleForDraft = context
    ? (project.chapters.find((entry) => entry.id === context.chapterId)
        ?.title ?? t`原文引用`)
    : "";
  function clearReference(sessionId: string, reference: typeof context) {
    setReferences((current) => {
      if (current[sessionId] !== reference) return current;
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
  }
  const runId = ai.snapshot?.run?.id;
  const analysisChapterId = ai.snapshot?.run?.workspaceContext?.chapterId;
  const analysisTarget = useMemo(
    () =>
      ai.active && panel === "inspector" && runId && analysisChapterId
        ? { type: "assistant" as const, runId, chapterId: analysisChapterId }
        : null,
    [ai.active, panel, runId, analysisChapterId],
  );
  const { progress, readFailed: analysisReadFailed } = useAnalysisProgress(
    analysisTarget,
    ai.active,
    ai.snapshot?.session.sequence,
  );
  const issues = useChapterAnalysisIssues(
    project.id,
    null,
    snapshot?.revision ?? 0,
    "",
  );
  const pendingIssue = useRef<{
    chapterId: string;
    segment: Segment;
    surface?: "directory";
  } | null>(null);
  const pendingResult = useRef<{
    chapterId: string;
    candidateId: string | null;
  } | null>(null);
  const currentChapter = useRef(chapter.id);
  currentChapter.current = chapter.id;
  const sourceActions = useSourceActions(
    viewport,
    chapter.id,
    visible && !reader.readOnly && !inCharacterCenter,
  );
  const [showRoles, setShowRoles] = useWorkspaceState(
    project.id,
    "showSourceRoles",
    true,
  );
  const activeAnalysisVersion = snapshot?.stale
    ? null
    : (snapshot?.versionId ?? null);
  const resultId = ai.snapshot?.records
    .flatMap((record) => [
      ...record.results,
      ...Object.values(record.tools).filter(
        (reference) => reference.kind === "chapter_analysis",
      ),
    ])
    .map((reference) => reference.id)
    .join(":");
  useEffect(() => {
    if (resultId) {
      void analysis.reload().catch(() => {});
      issues.reload();
    }
  }, [resultId, analysis.reload, issues.reload]);
  const jumpToExcerpt = useCallback(
    async (range: ByteRange, isCurrent: () => boolean) => {
      const excerpt = await commands.chapterAnalysisExcerpt(
        project.id,
        chapter.id,
        range,
      );
      if (!isCurrent()) return;
      setEvidence({ chapterId: chapter.id, range });
      jumpToLine(excerpt.line);
    },
    [project.id, chapter.id, jumpToLine],
  );
  const locate = useCallback(
    (
      range: ByteRange,
      surface: "inspector" | "audio" | "directory" = "inspector",
    ) =>
      read(
        surface,
        locateFailure,
        (isCurrent) => jumpToExcerpt(range, isCurrent),
        { locating: true },
      ),
    [read, locateFailure, jumpToExcerpt],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reading position resets on chapter identity even when two sources share the same first line.
  useEffect(() => {
    const pending =
      pendingIssue.current?.chapterId === chapter.id
        ? pendingIssue.current
        : null;
    setSelected(pending?.segment ?? null);
    setAudioDialog(null);
    setCandidateId(
      pendingResult.current?.chapterId === chapter.id
        ? pendingResult.current.candidateId
        : null,
    );
    pendingResult.current = null;
    setLocatedLine(reading.startLine);
    jumpToLine(reading.startLine, 44);
    if (pending) {
      pendingIssue.current = null;
      void locate(pending.segment.range, pending.surface);
    }
  }, [chapter.id, reading.startLine]);
  const rememberLocation = useReadingHandoff({
    visible,
    location: mode?.location ?? null,
    chapters: project.chapters,
    chapter,
    readingStart: reading.startLine,
    selectChapter: setChapterId,
    jumpToLine,
    setLocatedLine,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Structure commits must refresh host-owned validity even if the chapter identity survived.
  useEffect(() => {
    if (visible) void analysis.reload().catch(() => {});
  }, [visible, project.revision, analysis.reload]);
  const saved = useCallback(
    async (minimumRevision?: number) => {
      // A completed command for the previous chapter must not reload into a new scope.
      if (!workspaceMounted.current || currentChapter.current !== chapter.id)
        throw new Error("chapter_changed");
      await analysis.reload(minimumRevision);
      if (!workspaceMounted.current || currentChapter.current !== chapter.id)
        throw new Error("chapter_changed");
      await audio.refresh();
      if (!workspaceMounted.current || currentChapter.current !== chapter.id)
        throw new Error("chapter_changed");
      setCandidateId(null);
    },
    [analysis.reload, audio.refresh, chapter.id],
  );
  const playbackChapterMissing = t`原播放章节已不可用。`;
  useEffect(() => {
    if (!visible || inCharacterCenter || returnTarget?.projectId !== project.id)
      return;
    if (!project.chapters.some((item) => item.id === returnTarget.chapterId)) {
      report("audio", { message: playbackChapterMissing });
      clearReturn(returnTarget.id);
      return;
    }
    if (returnTarget.chapterId !== chapter.id) {
      void afterPauseExit(() => setChapterIdValue(returnTarget.chapterId));
      return;
    }
    void locate(returnTarget.range, "audio").then(() =>
      clearReturn(returnTarget.id),
    );
  }, [
    returnTarget,
    visible,
    inCharacterCenter,
    project.id,
    project.chapters,
    chapter.id,
    afterPauseExit,
    setChapterIdValue,
    locate,
    clearReturn,
    playbackChapterMissing,
    report,
  ]);
  const choose = (
    s: Segment,
    {
      edit = true,
      isCurrent,
      passage,
    }: {
      edit?: boolean;
      isCurrent?: () => boolean;
      passage?: ByteRange;
    } = {},
  ) =>
    afterPauseExit(() => {
      if (isCurrent?.() === false) return;
      setPauseObject(null);
      setEvidence(null);
      setSelected(s, passage);
      setCandidateId(null);
      if (!edit && panel === "assistant" && inspectorOpen) return;
      setPanel("inspector");
      setInspectorOpen(true);
      if (small) setDirectoryOpen(false);
    });
  const headerTarget = chrome?.leading;
  const {
    paneLayout,
    readerLayout,
    directoryColumn,
    assistantColumn,
    maxInspectorWidth,
    visibleInspectorWidth,
    headerGeometry,
  } = useWorkspacePaneGeometry({
    inCharacterCenter,
    small,
    directoryColumnOpen,
    directoryWidth,
    inspectorWidth,
    headerTarget,
    readOnly: reader.readOnly,
    visible,
  });

  function locateSourceRange(
    range: ByteRange,
    surface: "audio" | "assistant",
    focusInspector = false,
  ) {
    void afterPauseExit(() => {
      setPauseObject(null);
      void read(
        surface,
        locateFailure,
        async (isCurrent) => {
          const containsStart = (segment: Segment) =>
            segment.range.start <= range.start &&
            range.start < segment.range.end;
          let segment = analysisVersion
            ? analysis.segments.find(containsStart)
            : undefined;
          if (!segment && analysisVersion) {
            const page = await commands.chapterAnalysisSegments(
              project.id,
              analysisVersion,
              range,
              null,
            );
            segment = page.segments.find(containsStart);
          }
          // A saved selection may cover only part of a segment, or cross several.
          if (
            surface === "assistant" &&
            segment &&
            (segment.range.start !== range.start ||
              segment.range.end !== range.end)
          ) {
            segment = undefined;
          }
          if (
            !isCurrent() ||
            (segment && !(await choose(segment, { isCurrent, passage: range })))
          )
            return;
          if (!isCurrent()) return;
          if (!segment) {
            setCandidateId(null);
            setSelected(null, range);
          }
          if (surface === "assistant") {
            if (!segment) openChapterPanel("inspector");
            if (inCharacterCenter) await mode?.navigateSection("chapters");
          }
          await jumpToExcerpt(range, isCurrent);
          if (!isCurrent()) return;
          if (focusInspector)
            inspectorTab.current?.focus({ preventScroll: true });
        },
        {
          locating: true,
          relevant: surface === "audio" ? sameAudioMode : undefined,
        },
      );
    });
  }

  const leading = !inCharacterCenter && (
    <IconAction
      label={t`目录`}
      hint={directoryVisible ? t`收起目录` : t`显示目录`}
      expanded={directoryVisible}
      controls={`${panelId}-directory`}
      buttonRef={directoryButton}
      onPointerDown={() => {
        if (small && !directoryVisible) rememberInspectorFocus();
      }}
      onClick={toggleDirectory}
    >
      <PanelToggleIcon side="left" expanded={directoryVisible} />
    </IconAction>
  );
  const rightPanelLabel = t`右侧面板`;
  const assistantTabLabel = t({
    comment: "Icon tab for the chapter workspace AI assistant view",
    message: "AI 助手",
  });
  const inspectorTabLabel = t({
    comment:
      "Icon tab for the properties of the selected text or audio segment",
    message: "片段属性",
  });
  function toggleRightPanelAfterSave() {
    void afterPauseExit(toggleRightPanel);
  }
  useHotkey(
    appHotkeys["workspace.toggleInspector"],
    toggleRightPanelAfterSave,
    {
      enabled: visible && !reader.readOnly,
    },
  );
  const trailing = !reader.readOnly && (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={rightPanelButton}
            size="sm"
            variant="ghost"
            aria-label={rightPanelLabel}
            aria-expanded={assistantColumnOpen}
            aria-controls={`${panelId}-assistant`}
            className={cn(
              "h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground",
              assistantColumnOpen && "bg-accent text-foreground",
            )}
            onClick={toggleRightPanelAfterSave}
          />
        }
      >
        <PanelToggleIcon side="right" expanded={assistantColumnOpen} />
        <span>{rightView === "assistant" ? t`AI 助手` : t`章节检查`}</span>
      </TooltipTrigger>
      <TooltipContent>
        {assistantColumnOpen ? t`收起右侧面板` : t`显示右侧面板`}
      </TooltipContent>
    </Tooltip>
  );
  const localIssues = issues.rows;
  function changed(next: LocalProjectSnapshot_Serialize) {
    if (
      next.id !== initialProject.id ||
      next.id !== boundaryProject.current.id ||
      next.revision < initialProject.revision ||
      next.revision < boundaryProject.current.revision
    )
      return;
    boundaryProject.current = next;
    const top = viewport.current?.getBoundingClientRect().top ?? 0;
    const row = Array.from(
      viewport.current?.querySelectorAll<HTMLElement>("[data-source-row]") ??
        [],
    ).find((item) => item.getBoundingClientRect().bottom > top);
    const byte = row ? Number(row.dataset.sourceByte) : chapter.start;
    const nextChapter = chapterAtByte(next.chapters, chapter.sourceId, byte);
    if (nextChapter) {
      const location = {
        sourceId: chapter.sourceId,
        chapterId: nextChapter.id,
        byte,
        line: row ? Number(row.dataset.sourceRow) : reading.startLine,
        offset: row ? row.getBoundingClientRect().top - top : 44,
      };
      if (nextChapter.id !== chapter.id) {
        rememberLocation(location);
        setChapterId(nextChapter.id);
      } else {
        jumpToLine(location.line, location.offset);
      }
    } else if (!next.chapters.some((item) => item.id === chapter.id)) {
      const successor =
        next.chapters.find(
          (item) => item.sourceId === chapter.sourceId && item.start > byte,
        ) ?? next.chapters[Math.min(index, next.chapters.length - 1)];
      if (successor) setChapterIdValue(successor.id);
    }
    setProject(next);
    onChange?.(next);
    setSelected(null);
    setCandidateId(null);
    setEvidence(null);
  }
  const finishCleanup = useEffectEvent(
    (next: LocalProjectSnapshot_Serialize) => {
      changed(next);
      structure.clearDone();
      if (cleanup.review) void cleanup.inspect();
    },
  );
  useEffect(() => {
    if (
      inCleanupOperation &&
      structureOperation.phase === "done" &&
      structureOperation.snapshot
    )
      finishCleanup(structureOperation.snapshot);
  }, [inCleanupOperation, structureOperation]);
  function locateSource(
    sourceId: string,
    line: number,
    surface: "directory" | "source" | "split" = "directory",
  ) {
    void read(
      surface,
      locateFailure,
      async (isCurrent) => {
        const page = await reader.localProjectText(
          project.id,
          sourceId,
          line,
          1,
        );
        if (!isCurrent()) return;
        const row = page.lines[0];
        const target =
          row && chapterAtByte(project.chapters, sourceId, row.start);
        if (!target) throw new Error("source_location_unavailable");
        if (target.id !== chapter.id) {
          rememberLocation({
            sourceId,
            chapterId: target.id,
            byte: row.start,
            line,
            offset: 44,
          });
          setChapterId(target.id);
        } else {
          jumpToLine(line);
        }
        setLocatedLine(line);
      },
      {
        locating: true,
        relevant:
          surface === "split"
            ? () => currentSplitReference.current === splitReference
            : undefined,
      },
    );
  }
  const [reviewReturn, setReviewReturn] = useState<{
    sessionId: string;
    reviewSection: "chapters" | "characters";
    fromCharacterCenter: boolean;
    chapterId: string;
    line: number;
    byte: number;
    offset: number;
    trigger: HTMLElement;
  } | null>(null);
  const activeReviewReturn =
    reviewReturn?.reviewSection === (mode?.section ?? "chapters")
      ? reviewReturn
      : null;
  function captureReviewBookmark(
    trigger: HTMLElement,
    reviewSection: "chapters" | "characters",
  ) {
    const top = viewport.current?.getBoundingClientRect().top ?? 0;
    const row = Array.from(
      viewport.current?.querySelectorAll<HTMLElement>("[data-source-row]") ??
        [],
    ).find((item) => item.getBoundingClientRect().bottom > top);
    return {
      sessionId: ai.sessionId,
      reviewSection,
      fromCharacterCenter: inCharacterCenter,
      chapterId: chapter.id,
      line: row ? Number(row.dataset.sourceRow) : reading.startLine,
      byte: row ? Number(row.dataset.sourceByte) : chapter.start,
      offset: row ? row.getBoundingClientRect().top - top : 44,
      trigger,
    };
  }
  async function returnToAssistant() {
    const bookmark = activeReviewReturn;
    setReviewReturn(null);
    if (bookmark?.fromCharacterCenter) {
      setCharacterAssistantOpen(true);
      await mode?.navigateSection("characters");
    } else {
      openChapterPanel("assistant");
      if (inCharacterCenter) await mode?.navigateSection("chapters");
    }
    if (!bookmark || bookmark.sessionId !== ai.sessionId) return;
    const target = project.chapters.find(
      (item) => item.id === bookmark.chapterId,
    );
    if (target && !bookmark.fromCharacterCenter) {
      if (target.id !== chapter.id) {
        rememberLocation({ sourceId: target.sourceId, ...bookmark });
        setChapterId(target.id);
      } else {
        jumpToLine(bookmark.line, bookmark.offset);
        setLocatedLine(bookmark.line);
      }
    }
    requestAnimationFrame(() => {
      if (bookmark.trigger.isConnected) {
        bookmark.trigger.scrollIntoView({ block: "nearest" });
        bookmark.trigger.focus({ preventScroll: true });
      }
    });
  }
  function selectRightView(next: "assistant" | "inspector") {
    void afterPauseExit(() => {
      if (next === "assistant") {
        if (activeReviewReturn) void returnToAssistant();
        else openAssistant();
      } else {
        openChapterPanel(next);
        if (inCharacterCenter) void mode?.navigateSection("chapters");
      }
    });
  }

  async function reviewResult(
    reference: ResultReference,
    trigger: HTMLElement,
  ) {
    if (reference.kind === "chapter_split_proposal") {
      setSplitReference(reference);
      return;
    }
    if (reference.kind === "casting_suggestion") {
      setReviewReturn(captureReviewBookmark(trigger, "characters"));
      setCastReviewRunId(reference.id);
      await mode?.navigateSection("characters");
      setCastReviewRequest((n) => n + 1);
      return;
    }
    if (reference.kind !== "chapter_analysis") return;
    const bookmark = captureReviewBookmark(trigger, "chapters");
    const sessionId = ai.sessionId;
    await read(
      "assistant",
      t`无法打开章节分析结果。`,
      async (isCurrent) => {
        const target = await commands.chapterAnalysisResultTarget(
          project.id,
          reference.id,
        );
        if (!isCurrent()) return;
        if (!project.chapters.some((c) => c.id === target.chapterId)) {
          setVersionHistoryOpen(true);
          return;
        }
        const candidate = await commands
          .chapterAnalysisCandidate(project.id, reference.id)
          .catch((error: unknown) => {
            if (error !== "not_found") throw error;
            return null;
          });
        let segment: Segment | undefined;
        if (!candidate) {
          const current = await commands.chapterAnalysisSnapshot(
            project.id,
            target.chapterId,
          );
          if (!isCurrent()) return;
          if (current.versionId !== reference.id || current.stale) {
            setVersionHistoryOpen(true);
            return;
          }
          if (current.pendingCount > 0) {
            const page = await commands.chapterAnalysisIssues(
              project.id,
              target.chapterId,
              null,
              "",
            );
            segment = page.issues.find(
              (issue) => issue.versionId === reference.id,
            )?.segment;
          }
          if (!segment) {
            const page = await commands.chapterAnalysisSegments(
              project.id,
              reference.id,
              { start: current.binding.start, end: current.binding.end },
              null,
            );
            segment =
              page.segments.find((item) => item.kind === "speech") ??
              page.segments[0];
          }
        }
        if (!isCurrent()) return;
        if (target.chapterId !== chapter.id) {
          pendingResult.current = {
            chapterId: target.chapterId,
            candidateId: candidate?.id ?? null,
          };
          pendingIssue.current = segment
            ? { chapterId: target.chapterId, segment }
            : null;
          setChapterId(target.chapterId);
        } else {
          pendingResult.current = null;
          await analysis.reload();
          if (!isCurrent()) return;
          if (segment) await jumpToExcerpt(segment.range, isCurrent);
          if (!isCurrent()) return;
        }
        setReviewReturn(bookmark);
        setCandidateId(candidate?.id ?? null);
        setSelected(segment ?? null);
        setPanel("inspector");
        setInspectorOpen(true);
        if (small) setDirectoryOpen(false);
        if (inCharacterCenter) await mode?.navigateSection("chapters");
      },
      {
        relevant: () => currentSession.current === sessionId,
      },
    );
  }
  const inspectedRange =
    evidence?.chapterId === chapter.id ? evidence.range : selected?.range;
  const chapterAtLine = useMemo(
    () => chapterLineIndex(project.chapters),
    [project.chapters],
  );
  const structuralIssues = project.issues.map((i, n) => ({
    id: `structure:${n}:${i.sourceId}:${i.line}`,
    sourceId: i.sourceId,
    line: i.line,
    title:
      i.kind === "duplicate_heading"
        ? t`标题重复`
        : i.kind === "short_chapter"
          ? t`章节过短`
          : i.kind === "long_chapter"
            ? t`章节过长`
            : i.kind === "numbering_gap"
              ? t`章节编号跳变`
              : t`未识别到标题`,
    chapterTitle: chapterAtLine(i.sourceId, i.line)?.title ?? "",
    detail: undefined,
    filename: project.sources.find((s) => s.id === i.sourceId)?.filename ?? "",
  }));

  function sourceBoundary(line: number) {
    const isHeading = project.chapters.some(
      (item) => item.sourceId === chapter.sourceId && item.heading === line,
    );
    return {
      label: isHeading ? t`合并此章` : t`从此行分章`,
      disabled:
        ai.active ||
        !!structureOperation ||
        line < reading.startLine ||
        (reading.endLine !== null && line >= reading.endLine),
      run: () =>
        void afterPauseExit(() => {
          setBoundary({
            projectId: project.id,
            projectTitle: project.title,
            chapterTitle: chapter.title,
            filename: source?.filename ?? "",
            line,
            include: !isHeading,
            revision: project.revision,
            sourceId: chapter.sourceId,
            commandId: crypto.randomUUID(),
          });
        }),
    };
  }
  function openSourceLine(
    line: number,
    anchor: HTMLElement | null,
    range: ByteRange,
  ) {
    setLocatedLine(line);
    setEvidence(null);
    setSelected(null, range);
    if (anchor && !reader.readOnly)
      sourceActions.show({ kind: "line", anchor, line });
  }
  const chapterTitle = !inCharacterCenter && (
    <StructureActions
      project={project}
      chapter={chapter}
      line={locatedLine}
      active={ai.active}
      readOnly={reader.readOnly}
      onChange={changed}
      onLocate={(sourceId, line) => locateSource(sourceId, line, "source")}
      onAddSources={onAddSources}
      editRequest={editRequest}
      onUndoAttribution={
        snapshot?.canUndo && !snapshot.stale
          ? () =>
              setManualAttribution({
                kind: "undo",
                source: snapshot.binding,
                revision: snapshot.revision,
              })
          : undefined
      }
      sourceStatus={
        snapshot?.stale
          ? t`分析已失效`
          : snapshot?.versionId
            ? snapshot.unassignedCount > 0
              ? t`部分已标注`
              : t`已保存初稿`
            : t`尚未分析`
      }
      onSourceChange={(sourceId) => {
        const target = project.chapters.find(
          (item) => item.sourceId === sourceId,
        );
        if (target) setChapterId(target.id);
      }}
      deferProposalResult={!!splitReference}
    />
  );
  const chapterActions = !inCharacterCenter && (
    <div
      data-slot="chapter-toolbar"
      className="flex shrink-0 flex-wrap items-center gap-1"
    >
      <IconAction
        label={t`上一章`}
        disabled={index === 0}
        onClick={() => setChapterId(project.chapters[index - 1].id)}
      >
        <ChevronLeftIcon />
      </IconAction>
      <IconAction
        label={t`下一章`}
        disabled={index + 1 === project.chapters.length}
        onClick={() => setChapterId(project.chapters[index + 1].id)}
      >
        <ChevronRightIcon />
      </IconAction>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" />}
          aria-label={t({
            comment:
              "Menu for manuscript spacing, line numbers, and speaker colors",
            message: "正文显示",
          })}
          title={t`正文显示`}
        >
          <SlidersHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          <DropdownMenuCheckboxItem
            checked={display === "compact"}
            onCheckedChange={(checked) =>
              setDisplay(checked ? "compact" : "original")
            }
          >
            <Trans comment="Show the manuscript without blank-line spacing when checked">
              紧凑显示
            </Trans>
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={readableWidth}
            onCheckedChange={setReadableWidth}
          >
            <Trans comment="Constrain manuscript line width for comfortable reading, similar to Obsidian's readable line length">
              缩减行宽
            </Trans>
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={showLineNumbers}
            onCheckedChange={setShowLineNumbers}
          >
            <Trans comment="Show original manuscript line numbers">
              显示行号
            </Trans>
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={showRoles}
            disabled={!activeAnalysisVersion}
            onCheckedChange={setShowRoles}
          >
            <Trans comment="Show speaker colors on their dialogue in the manuscript">
              显示角色标记
            </Trans>
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
  const analysisUnavailable = ai.active || requestUnavailable;
  const attributionUnavailable =
    analysisUnavailable || (audio.desktop && !settingsReady);
  const configuration =
    selectedModel && !needsModelConfirmation
      ? {
          selection: selectedModel.selection,
          revision: selectedModel.revision,
          reasoning: assistant.effectiveEffort,
        }
      : null;
  const listening = useChapterListening({
    chapterId: chapter.id,
    audio,
    player,
    configuration,
    analysisReady: !!analysisVersion,
    analyzing:
      ai.active && ai.snapshot?.run?.workspaceContext?.action === "analyze",
    enabled: visible && audio.desktop && settingsReady && !inspectingOtherMode,
    chooseModel: () =>
      assistant.models.length > 0
        ? showWorkflowAssistant(chapter.id)
        : openSettings("models"),
    prepareVoices: () => void navigate({ to: "/models" }),
    openConnection: () => openSettings("models"),
    openCasting: () => handleOpenBookAudioSettings(),
    useNarrator: () => setAudioMode("narrator"),
    useCpu: () => setAudioDevice("cpu"),
    restoringModel: assistant.modelState === "loading",
    parallelAnalysis: attributionUnavailable ? undefined : runChapterAnalysis,
    analysisFailed:
      !!ai.failure ||
      ["failed", "cancelled", "interrupted"].includes(
        ai.snapshot?.run?.status ?? "",
      ),
    afterPauseExit,
    onPrepared: () => {
      void analysis.reload().catch(() => {});
      issues.reload();
      void audio.refresh().catch(() => {});
      void reader
        .localProjectSnapshot(project.id)
        .then((fresh) => {
          if (
            workspaceMounted.current &&
            fresh.id === boundaryProject.current.id &&
            fresh.revision > boundaryProject.current.revision
          ) {
            boundaryProject.current = fresh;
            setProject(fresh);
            onChange?.(fresh);
          }
        })
        .catch(() => {});
    },
  });
  function runChapterAnalysis(): void {
    if (attributionUnavailable || analysisStarting.current) return;
    analysisStarting.current = true;
    openAssistant();
    void ai
      .send(t`分析本章`, "analyze")
      .catch(() => {
        // The assistant renders the scoped request error.
      })
      .finally(() => {
        analysisStarting.current = false;
      });
  }
  const runPendingReanalysis = useEffectEvent((chapterId: string) => {
    if (pendingReanalysis.current !== chapterId) return;
    pendingReanalysis.current = null;
    runChapterAnalysis();
  });
  useEffect(() => {
    runPendingReanalysis(chapter.id);
  }, [chapter.id]);
  function reanalyzeChapter(targetId: string) {
    if (attributionUnavailable || analysisStarting.current) return;
    if (targetId === chapter.id) {
      runChapterAnalysis();
    } else if (project.chapters.some((item) => item.id === targetId)) {
      pendingReanalysis.current = targetId;
      setChapterId(targetId);
    }
  }
  function startAiSplitCheck() {
    if (analysisUnavailable || !visible) return;
    openAssistant();
    void ai.send(t`请检查全书分章结构，提出可审阅的修复方案。`).catch(() => {
      // The assistant renders the scoped request error.
    });
  }
  function runSplitCheck() {
    cleanupTrigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    void cleanup.inspect();
  }
  function runCastingRequest(text: string) {
    if (analysisUnavailable) return;
    void ai.send(text, "cast").catch(() => {
      // The assistant renders the scoped request error.
    });
  }
  const analyzeCommand = {
    id: "analyze",
    label: currentAnalysis?.versionId ? t`重新分析` : t`分析本章角色`,
    Icon: AiDocumentScanIcon,
    disabled: attributionUnavailable,
    execute: runChapterAnalysis,
  };
  const reanalysisWarning =
    currentAnalysis?.versionId && currentAnalysis.humanRevision > 0
      ? t`重新分析可能更新已有人工归属，完成后可撤回。`
      : undefined;
  const splitCommand = {
    id: "split",
    label: t`检查分章`,
    Icon: FileSplitIcon,
    disabled: analysisUnavailable,
    execute: runSplitCheck,
  };
  const castingCommands = [
    {
      id: "cast",
      label: t({
        message: "推荐绑定音色",
        comment:
          "Assistant shortcut to suggest existing voices for unbound roles.",
      }),
      Icon: UserVoiceIcon,
      disabled: analysisUnavailable,
      execute: () =>
        runCastingRequest(
          t`请为本工程尚未绑定音色的角色和旁白，从现有音色目录推荐合适的绑定候选，交给我审阅。`,
        ),
    },
    {
      id: "design-voices",
      label: t({
        message: "AI 设计音色",
        comment:
          "Assistant shortcut to propose original voices for unbound roles.",
      }),
      Icon: AiVoiceIcon,
      disabled: analysisUnavailable,
      execute: () =>
        runCastingRequest(
          t`请为本工程尚未绑定音色的角色和旁白设计新音色，提供设计草稿供我审阅。`,
        ),
    },
  ];
  const assistantCommands = requestUnavailable
    ? []
    : [analyzeCommand, splitCommand, ...castingCommands];
  const chapterCommand = analysisVersion
    ? {
        id: "listen",
        label: t`收听本章多角色版`,
        Icon: HeadphonesIcon,
        disabled: listening.disabled,
        execute: listening.start,
      }
    : analyzeCommand;
  const suggestedActions = selectedModel
    ? inCharacterCenter
      ? castingCommands
      : [chapterCommand, splitCommand]
    : !inCharacterCenter && analysisVersion
      ? [chapterCommand]
      : [];
  const modelHint = {
    loading: null,
    error: t`未能读取助手模型。`,
    empty: inCharacterCenter
      ? t`连接模型后，即可推荐或设计音色。`
      : t`连接模型后，即可分析角色、检查分章。`,
    choose: t`先在输入框下方选择助手模型。`,
    ready: null,
  }[assistant.modelState];
  const assistantSuggestions = (
    <div
      data-slot={
        inCharacterCenter ? "casting-suggestions" : "chapter-suggestions"
      }
      className="mx-auto flex w-full max-w-80 flex-col gap-1"
    >
      <p className="mb-1.5 line-clamp-2 px-2.5 text-sm font-medium wrap-anywhere">
        {inCharacterCenter ? t`角色配音` : chapter.title || t`本章`}
      </p>
      {modelHint && (
        <p className="px-2.5 text-sm leading-6 text-muted-foreground">
          {modelHint}
        </p>
      )}
      {suggestedActions.map(({ id, label, Icon, disabled, execute }) => (
        <Button
          key={id}
          variant="ghost"
          className="h-auto min-h-9 w-full justify-start gap-2 rounded-md px-2.5 py-2 text-left whitespace-normal [&>svg]:text-muted-foreground"
          disabled={disabled}
          data-action={id === "analyze" ? "analyze-chapter" : undefined}
          title={id === "analyze" ? reanalysisWarning : undefined}
          onClick={execute}
        >
          <Icon />
          <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </Button>
      ))}
    </div>
  );
  const workspaceHeader = (
    <div className="flex h-full min-w-0 items-center">
      <div
        data-slot="directory-header"
        className="relative flex h-full shrink-0 items-center"
        style={{
          width: headerTarget
            ? headerGeometry.directory || undefined
            : undefined,
        }}
      >
        {leading}
        <div data-tauri-drag-region="" className="h-full flex-1" />
      </div>
      {headerGeometry.directory > 0 && headerTarget && (
        <span
          aria-hidden
          data-slot="directory-header-divider"
          className="h-4 w-px shrink-0 bg-border"
        />
      )}
      <div
        data-slot="reader-header"
        className="flex h-full min-w-0 flex-1 items-center gap-1 px-1.5"
      >
        {chapterTitle}
        {(analysis.failure || issues.failed) && (
          <ActionFeedback
            message={t`无法读取章节分析或待检查项，已有结果保留。`}
          >
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                issues.reload();
                void analysis.reload().catch(() => {});
              }}
            >
              <Trans>重试读取</Trans>
            </Button>
          </ActionFeedback>
        )}
        {!reader.readOnly &&
          !inCharacterCenter &&
          snapshot?.versionId &&
          !snapshot.stale &&
          snapshot.unassignedCount > 0 && (
            <span className="shrink-0 text-xs text-muted-foreground">
              <Trans>部分已标注</Trans>
            </span>
          )}
        {reader.readOnly && !inCharacterCenter && (
          <span className="shrink-0 text-xs text-muted-foreground">
            <Trans>只读预览</Trans>
          </span>
        )}
        <div data-tauri-drag-region="" className="h-full min-w-1 flex-1" />
        {headerGeometry.reader > 0 &&
        headerGeometry.reader < 300 &&
        chapterActions ? (
          <Popover>
            <PopoverTrigger
              render={<Button size="icon-sm" variant="ghost" />}
              aria-label={t`原文工具`}
              title={t`原文工具`}
            >
              <EllipsisIcon />
            </PopoverTrigger>
            <PopoverContent align="end">{chapterActions}</PopoverContent>
          </Popover>
        ) : (
          chapterActions
        )}
      </div>
      {headerGeometry.assistant > 0 && headerTarget && (
        <span
          aria-hidden
          data-slot="assistant-header-divider"
          className="h-4 w-px shrink-0 bg-border"
        />
      )}
      {trailing && (
        <div
          data-slot="assistant-header"
          className="flex h-full min-w-max shrink-0 items-center justify-end pr-2"
          style={{
            width: headerTarget
              ? headerGeometry.assistant || undefined
              : undefined,
          }}
        >
          <div data-tauri-drag-region="" className="h-full flex-1" />
          {trailing}
        </div>
      )}
    </div>
  );
  const structureRequest = structureOperation?.request;
  const recoveryInAssistant =
    assistantColumnOpen &&
    rightView === "assistant" &&
    structureRequest?.kind === "proposal" &&
    structureRequest.surface === "assistant" &&
    ai.snapshot?.records.some((record) =>
      [...record.results, ...Object.values(record.tools)].some(
        (result) =>
          result.kind === "chapter_split_proposal" &&
          result.id === structureRequest.proposalId,
      ),
    );
  function showAudioRun(run: AudioTaskTarget) {
    if (
      run.projectId !== project.id ||
      !project.chapters.some(({ id }) => id === run.chapterId)
    )
      return;
    void afterPauseExit(() => {
      setViewMode({ chapterId: run.chapterId, mode: run.mode });
      if (run.chapterId !== chapter.id) setChapterIdValue(run.chapterId);
      if (inCharacterCenter) void mode?.navigateSection("chapters");
    });
  }

  function showWorkflowAssistant(chapterId: string) {
    void afterPauseExit(() => {
      if (chapterId !== chapter.id) setChapterIdValue(chapterId);
      openAssistant();
      requestAnimationFrame(() =>
        inspectorPanel.current?.focus({ preventScroll: true }),
      );
    });
  }

  const [modeGuideOpen, setModeGuideOpen] = useState(false);
  const modeGuidePromptedRef = useRef<string | null>(null);
  const llmConfigured = !!selectedModel;

  useEffect(() => {
    if (
      reader.readOnly ||
      !visible ||
      !audio.desktop ||
      !settingsReady ||
      modeConfigured ||
      activeAudioDialog !== null
    ) {
      return;
    }
    if (modeGuidePromptedRef.current === project.id) return;
    modeGuidePromptedRef.current = project.id;
    setModeGuideOpen(true);
    captureAnalyticsEvent("book_mode_guide_shown", {
      trigger: "first_open",
      llm_configured: llmConfigured,
    });
  }, [
    activeAudioDialog,
    audio.desktop,
    llmConfigured,
    modeConfigured,
    project.id,
    reader.readOnly,
    settingsReady,
    visible,
  ]);

  const handleConfirmBookModeGuide = useCallback(
    (nextMode: ChapterAudioMode) => {
      const changed = nextMode !== audioMode;
      setModeGuideOpen(false);
      if (changed) setAudioMode(nextMode);
      else confirmAudioMode();
      captureAnalyticsEvent("book_mode_selected", {
        mode: nextMode === "narrator" ? "single_voice" : "multi_role",
        trigger: "first_open",
        changed,
      });
    },
    [audioMode, confirmAudioMode, setAudioMode],
  );

  const handleSkipBookModeGuide = useCallback(() => {
    setModeGuideOpen(false);
    confirmAudioMode();
    captureAnalyticsEvent("book_mode_guide_skipped", {
      llm_configured: llmConfigured,
    });
  }, [confirmAudioMode, llmConfigured]);

  const handleOpenLlmFromModeGuide = useCallback(() => {
    setModeGuideOpen(false);
    openSettings("models");
  }, [openSettings]);

  const handleOpenBookAudioSettings = () => {
    if (activeAudioDialog !== "settings") {
      captureAnalyticsEvent("book_mode_guide_shown", {
        trigger: "manual_settings",
        llm_configured: llmConfigured,
      });
    }
    openChapterAudioSettings();
  };

  const showSettingsHint =
    bookSettings.snapshot &&
    !bookSettings.snapshot.guideSeen &&
    !bookSettings.failed;
  const queueWorkspace: QueueWorkspace | undefined =
    visible && !inCharacterCenter && audio.desktop && bookSettings.snapshot
      ? {
          projectId: project.id,
          chapters: project.chapters,
          chapterId: chapter.id,
          mode: audioMode,
          settingsReady,
          recordingRevision:
            audio.status?.run.id +
            "-" +
            audio.status?.run.status +
            "-" +
            audio.status?.run.adoption,
          configuration,
        }
      : undefined;
  const playbackQueue = usePlaybackQueue(player, queueWorkspace);
  const directoryPlayback =
    audio.desktop && bookSettings.snapshot
      ? {
          playingChapterId:
            playbackQueue.waiting && playbackQueue.projectId === project.id
              ? playbackQueue.waiting.chapterId
              : playbackQueue.target?.projectId === project.id
                ? playbackQueue.target.chapterId
                : undefined,
          playbackFailed:
            playbackQueue.target?.projectId === project.id &&
            player.state.failed &&
            player.state.gapIndex == null,
          batch: playbackQueue.directoryBatch,
          rowError:
            playbackQueue.rowError?.projectId === project.id
              ? playbackQueue.rowError
              : null,
          onPlayChapter: (chapterIdToPlay: string) =>
            playbackQueue.directoryManagement
              ? void playbackQueue.directoryManagement.act(
                  chapterIdToPlay,
                  "play",
                )
              : void playbackQueue.choose(chapterIdToPlay, {
                  projectId: project.id,
                  mode: audioMode,
                }),
        }
      : undefined;
  const audioSettingsProps = {
    management: playbackQueue.directoryManagement,
    projectId: project.id,
    chapter,
    auditionRange,
    mode: audioMode,
    playback,
    onPlayback: setPlayback,
    autoStyle,
    onAutoStyle: setAutoStyle,
    device: audioDevice,
    showMetal: isMac,
    narrator: currentNarrator,
    onMode: (nextMode: ChapterAudioMode) => {
      if (nextMode !== audioMode) {
        captureAnalyticsEvent("book_mode_selected", {
          mode: nextMode === "narrator" ? "single_voice" : "multi_role",
          trigger: "manual_settings",
          changed: true,
        });
      }
      setAudioMode(nextMode);
    },
    onDevice: setAudioDevice,
    recordedNarrator: audio.frozenNarrator,
    versionModels:
      audio.status?.run.mode === audioMode ? audio.status.run.models : [],
    busy: !!audio.active || audio.starting || listening.preparing,
    settingsReady,
    listening,
    // 朗读设置的入口在弹层里，离开设置页时弹层已关闭：焦点归还到弹层的触发按钮。
    onOpenSpeechSettings: (entry: HTMLElement) => {
      const returnFocusTo = audioDialogTrigger.current || entry;
      closeAudioDialogFor(() => openSettings("speech", returnFocusTo));
    },
    onRegenerate:
      (audio.preflight === "ready" || bookSettings.saving) &&
      !listening.running &&
      audio.status &&
      !audio.active &&
      (!audio.restartRequired || audio.status.run.status === "succeeded") &&
      (audioMode !== "narrator" || currentNarrator)
        ? () => closeAudioDialogFor(() => startChapterAudio(true))
        : undefined,
  };

  function renderWorkflowAction() {
    const run = ai.snapshot?.run;
    const context = run?.workspaceContext;
    const taskChapter =
      context?.chapterId &&
      context.action !== "compact" &&
      (activeRun(run) || run?.status === "waiting_for_input")
        ? project.chapters.find(({ id }) => id === context.chapterId)
        : undefined;
    const recovery = audio.interruptedElsewhere;
    let label: string;
    let target: string | undefined;
    let onClick: () => void;
    if (taskChapter) {
      const here = taskChapter.id === chapter.id;
      label = here ? t`查看助手任务` : t`返回原任务`;
      target = here ? undefined : taskChapter.title;
      onClick = () => showWorkflowAssistant(taskChapter.id);
    } else if (
      recovery &&
      project.chapters.some(({ id }) => id === recovery.chapterId)
    ) {
      label = t`返回原任务`;
      target = recovery.chapterTitle;
      onClick = () => showAudioRun(recovery);
    } else {
      return null;
    }
    return (
      <div className="flex min-w-0 items-center">
        <Button
          size="xs"
          variant="ghost"
          className="max-w-full"
          title={target ? `${label} · ${target}` : label}
          onClick={onClick}
        >
          <span className="truncate">{label}</span>
        </Button>
      </div>
    );
  }

  function revealInspector() {
    setPanel("inspector");
    setInspectorOpen(true);
    if (small) setDirectoryOpen(false);
  }

  function feedback(surface: WorkspaceFeedbackSurface, className?: string) {
    const notice = failure(surface);
    if (!notice) return null;
    return (
      <WorkspaceReadFailure
        key={`${surface}:${surface === "assistant" ? ai.sessionId : chapter.id}`}
        failure={notice}
        onDismiss={() => report(surface)}
        className={className}
      />
    );
  }
  const identityRefreshFailure = t`角色身份已保存，无法刷新章节状态。`;
  const bindingRefreshFailure = t`音色绑定已保存，无法刷新章节音频状态。`;
  const trackFeedback = feedback("audio");
  const bookSettingsError = bookSettings.failed && (
    <div role="alert" className="flex items-center gap-2 px-3 py-1 text-xs">
      <Trans>无法读取或保存本书的音频设置。</Trans>
      <Button
        size="xs"
        variant="ghost"
        onClick={() => bookSettings.request(null)}
      >
        <Trans>重新读取</Trans>
      </Button>
    </div>
  );
  const audioSettingsFeedback = feedback("audio-settings");
  const chapterNotices = (
    <>
      {visible && !reader.readOnly && (
        <BindingRecovery
          projectId={project.id}
          characters={characters}
          display={activeAudioDialog !== "check"}
          onIdentityReconciled={() =>
            void read("inspector", identityRefreshFailure, () => saved(), {
              relevant: sameAudioMode,
            })
          }
          onReconciled={(snapshot) => {
            if (
              snapshot.project.id === boundaryProject.current.id &&
              snapshot.project.revision >= boundaryProject.current.revision
            ) {
              boundaryProject.current = snapshot.project;
              setProject(snapshot.project);
              onChange?.(snapshot.project);
            }
            void read(
              "audio-settings",
              bindingRefreshFailure,
              async (isCurrent) => {
                if (
                  audio.blockers ||
                  (audio.mode === "multi_role" &&
                    analysisVersion &&
                    !audio.active)
                )
                  await currentAudio.current.check();
                if (isCurrent()) await currentAudio.current.refresh();
              },
              { relevant: sameAudioMode },
            );
          }}
        />
      )}
      {!reader.readOnly &&
        !recoveryInAssistant &&
        !(inCleanupOperation && cleanup.review) && (
          <StructureRecovery operations={structure} onRead={changed} />
        )}
      <ChapterRecoveryNotices
        chapters={project.chapters}
        candidateIds={snapshot?.candidateIds}
        candidateOperations={pendingCandidateOperations}
        segmentEdits={pendingSegmentEdits}
        onCandidate={(chapterId, candidateId) => {
          if (chapterId !== chapter.id) {
            pendingResult.current = { chapterId, candidateId };
            setChapterId(chapterId);
          } else setCandidateId(candidateId);
          revealInspector();
        }}
        onSegment={(chapterId, segment) => {
          setCandidateId(null);
          if (chapterId !== chapter.id) {
            pendingIssue.current = { chapterId, segment };
            setChapterId(chapterId);
          } else {
            choose(segment);
            void locate(segment.range);
          }
          revealInspector();
        }}
        onNewCandidate={(id) => {
          setCandidateId(id);
          revealInspector();
        }}
      />
    </>
  );

  return (
    <main
      aria-label={t`章节工作台`}
      data-source-id={chapter.sourceId}
      data-chapter-id={chapter.id}
      data-chapter-byte={chapter.start}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-card"
    >
      {!visible ? null : chrome ? (
        chrome.leading && createPortal(workspaceHeader, chrome.leading)
      ) : (
        <header className="h-11 shrink-0 border-b px-2">
          {workspaceHeader}
        </header>
      )}
      <div
        ref={paneLayout}
        className="grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[minmax(0,1fr)_auto] overflow-hidden"
      >
        <div
          ref={directoryColumn}
          className="workspace-pane col-start-1 row-start-1"
          data-open={directoryColumnOpen}
          inert={!directoryColumnOpen}
          style={
            { "--workspace-pane-width": `${directoryWidth}px` } as CSSProperties
          }
        >
          <aside
            id={`${panelId}-directory`}
            aria-label={t`章节目录`}
            className="flex min-h-0 shrink-0 flex-col border-r"
            style={{ width: directoryWidth }}
          >
            <ChapterDirectory
              project={project}
              onCheckStructure={
                reader.readOnly
                  ? undefined
                  : (returnFocusTo) => {
                      cleanupTrigger.current = returnFocusTo ?? null;
                      void cleanup.inspect();
                    }
              }
              selectedId={chapter.id}
              onSelect={(c) => setChapterId(c.id)}
              onLocate={locateSource}
              feedback={feedback("directory", "border-b")}
              management={playbackQueue.directoryManagement}
              playback={directoryPlayback}
              onEdit={
                reader.readOnly
                  ? undefined
                  : (target) =>
                      setEditRequest({
                        chapter: target,
                        onHandled: () => setEditRequest(undefined),
                      })
              }
              editDisabled={structure.hasPending()}
              review={{
                issues: [
                  ...structuralIssues,
                  ...localIssues.map((issue) => {
                    const c = project.chapters.find(
                      (c) => c.id === issue.chapterId,
                    );
                    const s = issue.segment;
                    return {
                      id: s.id,
                      sourceId: c?.sourceId ?? chapter.sourceId,
                      title:
                        s.attribution.state === "unknown"
                          ? t`归属未知`
                          : s.attribution.state === "ambiguous"
                            ? t`归属有歧义`
                            : t`待审阅片段`,
                      chapterTitle: c?.title ?? "",
                      filename:
                        project.sources.find(
                          (source) => source.id === c?.sourceId,
                        )?.filename ?? "",
                      detail: c?.title ?? "",
                    };
                  }),
                ],
                hasMore: issues.hasMore,
                onLoadMore: () => void issues.loadMore(),
                onRetry: issues.reload,
                total:
                  project.issues.length +
                  (analysis.data?.directory
                    .filter((item) => !item.stale)
                    .reduce((count, item) => count + item.pendingCount, 0) ??
                    0),
                failed: issues.failed,
                description: t`章节结构问题与人物归属审阅分别记录。`,
                emptyTitle: issues.failed
                  ? t`未能读取待检查项`
                  : t`全书暂无待检查项`,
                emptyDescription: issues.failed
                  ? t`请重试读取，已有分析与人工修正保留。`
                  : t`可检查分章或分析本章；没有问题不代表所有归属已确认。`,
                onSelect: (id) => {
                  const structural = structuralIssues.find((i) => i.id === id);
                  if (structural) {
                    locateSource(structural.sourceId, structural.line);
                    return;
                  }
                  const issue = localIssues.find((i) => i.segment.id === id);
                  if (!issue) return;
                  setShowRoles(true);
                  if (issue.chapterId !== chapter.id) {
                    pendingIssue.current = {
                      chapterId: issue.chapterId,
                      segment: issue.segment,
                      surface: "directory",
                    };
                    setChapterId(issue.chapterId);
                    setPanel("inspector");
                    setInspectorOpen(true);
                    if (small) setDirectoryOpen(false);
                  } else {
                    choose(issue.segment);
                    void locate(issue.segment.range, "directory");
                  }
                },
              }}
            />
          </aside>
          <PanelResizeHandle
            label={t`调整目录宽度`}
            controls={`${panelId}-directory`}
            value={directoryWidth}
            min={280}
            max={400}
            onChange={setDirectoryWidth}
          />
        </div>
        <div
          ref={readerLayout}
          data-slot="chapter-reader"
          className="col-start-2 row-start-1 flex min-h-0 min-w-0 flex-col"
        >
          {visible && (
            <div className="max-h-[25%] shrink-0 overflow-y-auto empty:hidden">
              {chapterNotices}
            </div>
          )}
          {inCharacterCenter && reader.readOnly ? (
            <div className="p-6 text-sm text-muted-foreground">
              <Trans>示例工程仅供阅读；在真实工程中可管理角色与声音。</Trans>
            </div>
          ) : inCharacterCenter ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {activeReviewReturn ? (
                <div className="shrink-0 border-b p-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void returnToAssistant()}
                  >
                    <ArrowLeftIcon />
                    <Trans>返回 AI 助手</Trans>
                  </Button>
                </div>
              ) : null}
              <CharacterCenter
                projectId={project.id}
                chapterId={chapter.id}
                revision={snapshot?.revision ?? 0}
                projectRevision={project.revision}
                characters={characters}
                speakerColors={speakerColors}
                chapters={project.chapters}
                selectedRange={selected?.range ?? null}
                audioMode={audioMode}
                onSwitchToMultiRole={() => {
                  setAudioMode("multi_role");
                  captureAnalyticsEvent("book_mode_selected", {
                    mode: "multi_role",
                    trigger: "manual_settings",
                    changed: audioMode !== "multi_role",
                  });
                  void mode?.navigateSection("chapters");
                }}
                onBackToChapters={() => {
                  void mode?.navigateSection("chapters");
                }}
                castRunning={ai.active}
                reviewRequest={castReviewRequest}
                reviewRunId={castReviewRunId}
                onLocate={async (id, version, segmentId, range) => {
                  const page = await commands.chapterAnalysisSegments(
                    project.id,
                    version,
                    range,
                    null,
                  );
                  const segment = page.segments.find(
                    (seg) => seg.id === segmentId,
                  );
                  if (!segment) throw new Error("analysis_not_found");
                  if (id === chapter.id) {
                    choose(segment);
                    await locate(range);
                  } else {
                    pendingIssue.current = { chapterId: id, segment };
                    setChapterId(id);
                    setPanel("inspector");
                    setInspectorOpen(true);
                    if (small) setDirectoryOpen(false);
                  }
                  await mode?.navigateSection("chapters");
                }}
                onSaved={saved}
              />
            </div>
          ) : null}
          <section
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1 flex-col",
              inCharacterCenter ? "hidden" : "flex",
            )}
          >
            <VirtualSourceReader
              visible={visible && !inCharacterCenter}
              projectId={project.id}
              sourceId={chapter.sourceId}
              hash={source?.sha256 ?? ""}
              startLine={Math.max(reading.startLine, targetLine - 2)}
              targetOffset={targetOffset}
              targetLine={targetLine}
              reloadKey={reloadKey}
              viewportRef={viewport}
              range={reading}
              display={display}
              showLineNumbers={showLineNumbers}
              onLoadedRange={analysis.loadedRange}
              layoutKey={
                activeAnalysisVersion
                  ? `roles:${activeAnalysisVersion}:${showRoles}:width:${readableWidth}`
                  : `lines:width:${readableWidth}`
              }
              renderLine={(line) => (
                <WorkspaceSourceLine
                  key={line.line}
                  line={line}
                  heading={chapter.heading === line.line}
                  projectId={project.id}
                  chapterId={chapter.id}
                  playback={player.state}
                  evidence={evidence}
                  analysis={activeAnalysisVersion ? analysis.segments : null}
                  characters={characters}
                  speakerColors={speakerColors}
                  selection={focused}
                  showRoles={showRoles}
                  readableWidth={readableWidth}
                  showLineNumbers={showLineNumbers}
                  located={locatedLine === line.line}
                  actions={sourceActions}
                  onLineSelect={openSourceLine}
                  onSegmentSelect={(segment, passage) => {
                    setLocatedLine(line.line);
                    choose(segment, { edit: false, passage });
                  }}
                />
              )}
            />
            {feedback(
              "source",
              "absolute end-3 bottom-3 z-10 max-w-[calc(100%_-_1.5rem)] rounded-lg border bg-popover shadow-sm",
            )}
            {!directoryColumnOpen &&
              feedback(
                "directory",
                "absolute start-3 top-3 z-10 max-w-[calc(100%_-_1.5rem)] rounded-lg border bg-popover shadow-sm",
              )}
            {!reader.readOnly && (
              <SourceActions
                actions={sourceActions}
                speakerColors={speakerColors}
                characters={characters}
                playback={segmentPlayback}
                boundary={sourceBoundary}
                getStyleOverride={narrationStyles.get}
                onEdit={(segment, passage) => choose(segment, { passage })}
                onAssign={
                  snapshot && !snapshot.stale
                    ? (range) => void assignSelection(range)
                    : undefined
                }
                onSuggestAttribution={
                  currentAnalysis && !currentAnalysis.stale
                    ? (range, selection) => {
                        const prompt = t`请根据附近原文判断这段选区的归属，并说明依据。`;
                        const draft = assistantDrafts[ai.sessionId] ?? "";
                        if (!draft.includes(prompt))
                          changeAssistantDraft(
                            [prompt, draft].filter(Boolean).join("\n\n"),
                          );
                        referenceSelection(selection.line, selection.text, {
                          source: currentAnalysis.binding,
                          revision: currentAnalysis.revision,
                          range,
                        });
                      }
                    : undefined
                }
                onReference={(selection) =>
                  referenceSelection(selection.line, selection.text)
                }
              />
            )}
          </section>
        </div>
        {!reader.readOnly && (
          <div
            ref={assistantColumn}
            className="workspace-pane col-start-3 row-start-1 justify-end"
            data-open={assistantColumnOpen}
            inert={!assistantColumnOpen}
            style={
              {
                "--workspace-pane-width": `${visibleInspectorWidth}px`,
              } as CSSProperties
            }
          >
            <PanelResizeHandle
              label={t`调整右侧面板宽度`}
              controls={`${panelId}-assistant`}
              value={visibleInspectorWidth}
              min={320}
              max={maxInspectorWidth}
              direction={-1}
              onChange={setInspectorWidth}
            />
            <aside
              ref={inspectorPanel}
              id={`${panelId}-assistant`}
              aria-label={t`AI 助手与检查器`}
              tabIndex={-1}
              className="flex min-h-0 shrink-0 flex-col overflow-hidden border-l"
              style={{ width: visibleInspectorWidth }}
            >
              <Tabs
                value={rightView}
                onValueChange={selectRightView}
                className="min-h-0 flex-1 gap-0"
              >
                <header className="flex h-11 shrink-0 items-center justify-between gap-1 border-b px-2">
                  <TabsList
                    variant="line"
                    size="icon"
                    animateIndicator={false}
                    aria-label={rightPanelLabel}
                  >
                    {[
                      {
                        value: "assistant",
                        label: assistantTabLabel,
                        Icon: AiChatIcon,
                        ref: assistantTab,
                      },
                      {
                        value: "inspector",
                        label: inspectorTabLabel,
                        Icon: SlidersHorizontalIcon,
                        ref: inspectorTab,
                      },
                    ].map(({ value, label, Icon, ref }) => (
                      <Tooltip key={value}>
                        <TooltipTrigger
                          render={
                            <TabsTrigger
                              value={value}
                              size="icon"
                              ref={ref}
                              aria-label={label}
                            />
                          }
                        >
                          <Icon />
                        </TooltipTrigger>
                        <TooltipContent side="bottom">{label}</TooltipContent>
                      </Tooltip>
                    ))}
                  </TabsList>
                  <div className="flex min-w-0 items-center gap-1">
                    {rightView === "assistant" ? (
                      <SessionPalette key={ai.projectId} ai={ai} />
                    ) : (
                      <>
                        {ai.failure && (
                          <ActionFeedback
                            message={t`助手请求未完成，已有结果保留；请在助手中查看并选择后续操作。`}
                          >
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setPanel("assistant");
                                setInspectorOpen(true);
                                if (small) setDirectoryOpen(false);
                              }}
                            >
                              <Trans>查看助手</Trans>
                            </Button>
                            {(ai.failure.detail === "configuration_changed" ||
                              ai.failure.detail ===
                                "configuration_unavailable") && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openSettings("models")}
                              >
                                <Trans>服务连接</Trans>
                              </Button>
                            )}
                          </ActionFeedback>
                        )}
                        {activeReviewReturn && (
                          <IconAction
                            label={t`返回 AI 助手`}
                            onClick={() => selectRightView("assistant")}
                          >
                            <ArrowLeftIcon />
                          </IconAction>
                        )}
                        <IconAction
                          label={t`分析版本历史`}
                          onClick={() => setVersionHistoryOpen(true)}
                        >
                          <HistoryIcon />
                        </IconAction>
                        <IconAction
                          label={t`角色`}
                          onClick={() => {
                            setReviewReturn(null);
                            setCastReviewRunId(null);
                            void mode?.navigateSection("characters");
                          }}
                        >
                          <UsersRoundIcon />
                        </IconAction>
                      </>
                    )}
                  </div>
                </header>
                <TabsContent
                  value="inspector"
                  keepMounted
                  render={<div />}
                  className="flex min-h-0 flex-col overflow-hidden text-base"
                >
                  {analysisReadFailed && ai.active && (
                    <p
                      role="status"
                      className="border-b px-3 py-2 text-xs text-muted-foreground"
                    >
                      {t`暂时无法读取分析进度`}
                    </p>
                  )}
                  {progress && !analysisReadFailed && ai.active && (
                    <div role="status" className="border-b px-3 py-2 text-xs">
                      <p>{t`正在分析 ${project.chapters.find((c) => c.id === analysisChapterId)?.title ?? t`章节`}`}</p>
                      <p className="text-muted-foreground">
                        {progress.agent?.stage === "review"
                          ? t`正在预审`
                          : t`正在标注`}
                        {progress.agent?.elapsedMs != null &&
                          ` · ${Math.round(progress.agent.elapsedMs / 1000)}s`}
                      </p>
                    </div>
                  )}
                  <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                    <div
                      ref={setPauseContainer}
                      className={pauseObject == null ? "hidden" : "p-3"}
                    />
                    {feedback("inspector", "shrink-0 border-b")}
                    <ChapterInspector
                      projectId={project.id}
                      chapter={chapter}
                      snapshot={snapshot}
                      characters={characters}
                      narrationStyles={narrationStyles}
                      narratorVoice={currentNarrator}
                      autoStyle={autoStyle}
                      inspectedSegment={
                        analysisVersion ? inspectedSegment : null
                      }
                      inspectedRange={inspectedRange}
                      auditionRange={auditionRange}
                      attributionPending={attributionPending}
                      edits={segmentEdits}
                      candidateId={candidateId}
                      candidateOperations={candidateOperations}
                      pauseOpen={pauseObject != null}
                      audio={audio}
                      player={player}
                      onCandidateSaved={async () => {
                        await saved();
                        setSelected(null);
                      }}
                      onSaved={saved}
                      onEditBoundary={(segment, snapshot) =>
                        setAnalysisBoundary({
                          chapterId: chapter.id,
                          segment,
                          snapshot,
                        })
                      }
                      onLocate={(range) => void locate(range)}
                    />
                  </div>
                </TabsContent>
                <TabsContent
                  value="assistant"
                  keepMounted
                  render={<div />}
                  className="flex min-h-0 flex-col overflow-hidden text-base"
                >
                  <ListeningBatchBanner
                    projectId={reader.readOnly ? undefined : project.id}
                    configuration={configuration}
                    settingsReady={settingsReady}
                  />
                  <AgentWorkspace
                    key={ai.sessionId}
                    resultVersion={`${project.revision}:${snapshot?.revision}:${panel}:${splitReference?.id ?? ""}`}
                    ai={ai}
                    projectId={project.id}
                    retryDisabled={!selectedModel || needsModelConfirmation}
                    chapterTitle={(id) =>
                      project.chapters.find((item) => item.id === id)?.title
                    }
                    onReview={(reference, trigger) =>
                      void reviewResult(reference, trigger)
                    }
                    domain={{
                      playChapter: (index, status) =>
                        player.start(index, status, {
                          follow: true,
                          listeningEntry: "assistant",
                        }),
                      projectRevision: project.revision,
                      selectionChapterId: chapter.id,
                      listen:
                        analysisVersion && audio.desktop
                          ? {
                              chapterId: chapter.id,
                              versionId: analysisVersion,
                              label: listening.label,
                              issue: listening.issue,
                              disabled: listening.disabled,
                              start: listening.startFromAssistant,
                            }
                          : undefined,
                      onReviewSelection: (suggestion) =>
                        void assignSelection(
                          suggestion.target.range,
                          suggestion,
                        ),
                      onReanalyze: attributionUnavailable
                        ? undefined
                        : reanalyzeChapter,
                      structureOperations: structure,
                      candidateOperations,
                      onStructureChange: changed,
                      onAnalysisSaved: async () => {
                        if (
                          !workspaceMounted.current ||
                          currentChapter.current !== chapter.id
                        )
                          throw new Error("chapter_changed");
                        await analysis.reload();
                        if (
                          workspaceMounted.current &&
                          currentChapter.current === chapter.id
                        )
                          await audio.refresh();
                      },
                      targetName: (target) =>
                        target.kind === "narrator"
                          ? undefined
                          : characters.find(
                              (item) => item.id === target.character_id,
                            )?.displayName,
                    }}
                    welcome={assistantSuggestions}
                    composer={
                      <>
                        {feedback("assistant")}
                        <WorkspaceAssistantComposer
                          draft={assistantDrafts[ai.sessionId] ?? ""}
                          onDraftChange={changeAssistantDraft}
                          assistant={assistant}
                          commands={assistantCommands}
                          context={context}
                          contextTitleForDraft={contextTitleForDraft}
                          clearReference={clearReference}
                          onOpenSettings={(returnFocusTo) =>
                            openSettings("models", returnFocusTo)
                          }
                        />
                      </>
                    }
                  />
                </TabsContent>
              </Tabs>
            </aside>
          </div>
        )}
        {!reader.readOnly && (
          <Dialog
            open={activeAudioDialog === "check"}
            onOpenChange={(open) => {
              if (!open) setAudioDialog(null);
            }}
          >
            <DialogContent
              scrollable="large"
              className="gap-0 sm:data-[scrollable=large]:max-w-xl"
              initialFocus={audioDialogHeading}
              finalFocus={() => {
                const trigger = audioDialogTrigger.current;
                if (trigger === false) return false;
                if (trigger?.isConnected && !trigger.matches(":disabled"))
                  return trigger;
                // 原入口消失时落到播放栏的下一步：生成被拦截时回到「生成前检查」，否则是主操作。
                const footer = chapterAudioFooter.current;
                return (
                  footer?.querySelector<HTMLButtonElement>(
                    "[data-action=chapter-audio-check]:enabled",
                  ) ??
                  footer?.querySelector<HTMLButtonElement>(
                    "[data-action=chapter-audio-primary]:enabled",
                  ) ??
                  rightPanelButton.current ??
                  false
                );
              }}
            >
              <DialogHeader className="flex-row items-baseline gap-3">
                <DialogTitle
                  className="shrink-0"
                  ref={audioDialogHeading}
                  tabIndex={-1}
                >
                  {t`生成前检查`}
                </DialogTitle>
                <DialogDescription
                  className="truncate text-xs"
                  title={chapter.title}
                >
                  {chapter.title}
                </DialogDescription>
              </DialogHeader>
              {activeAudioDialog === "check" && bookSettingsError}
              {activeAudioDialog === "check" && audioSettingsFeedback}
              {activeAudioDialog === "check" && (
                <>
                  <BindingRecovery
                    projectId={project.id}
                    characters={characters}
                  />
                  <ChapterGenerationCheck
                    audio={audio}
                    onLocate={(range) => {
                      setAudioDialog(null);
                      void locate(range, "audio");
                    }}
                    onRepairAttribution={(range) =>
                      closeAudioDialogFor(() =>
                        locateSourceRange(range, "audio", true),
                      )
                    }
                    onRepairGroupVoice={(range) =>
                      closeAudioDialogFor(() =>
                        locateSourceRange(range, "audio", true),
                      )
                    }
                    onLocateUnassigned={(range) =>
                      closeAudioDialogFor(() => {
                        void locate(range, "audio").then((located) => {
                          if (located)
                            viewport.current?.focus({ preventScroll: true });
                        });
                      })
                    }
                    onFillUnassigned={() =>
                      closeAudioDialogFor(() => {
                        if (snapshot && !snapshot.stale)
                          setManualAttribution({
                            kind: "fill",
                            source: snapshot.binding,
                            revision: snapshot.revision,
                          });
                      })
                    }
                    onUseCpu={() => setAudioDevice("cpu")}
                    onAnalyze={() =>
                      closeAudioDialogFor(() => {
                        if (!selectedModel) openSettings("models");
                        else if (needsModelConfirmation)
                          showWorkflowAssistant(chapter.id);
                        else runChapterAnalysis();
                      })
                    }
                    onCast={() =>
                      closeAudioDialogFor(() => {
                        setCastReviewRunId(null);
                        setCastReviewRequest(0);
                        void mode?.navigateSection("characters");
                      })
                    }
                    onModels={() => {
                      audioDialogTrigger.current = false;
                      setAudioDialog(null);
                    }}
                    renderVoice={(target, range) =>
                      audio.mode === "narrator" ? (
                        <ChapterAudioSettings
                          {...audioSettingsProps}
                          auditionRange={range ?? auditionRange}
                          narratorOnly
                        />
                      ) : (
                        <ChapterVoicePanel
                          projectId={project.id}
                          chapter={chapter}
                          characters={characters}
                          segment={null}
                          sourceRange={range}
                          attributionPending={false}
                          requestedTarget={target}
                        />
                      )
                    }
                  />
                </>
              )}
            </DialogContent>
          </Dialog>
        )}
        {!reader.readOnly && (
          <Dialog
            open={activeAudioDialog === "settings"}
            onOpenChange={(open) => {
              if (!open) setAudioDialog(null);
            }}
          >
            <DialogContent
              scrollable="standard"
              data-slot="book-audio-settings-panel"
              className="gap-0"
              initialFocus={audioDialogHeading}
              finalFocus={() => {
                const trigger = audioDialogTrigger.current;
                if (trigger === false) return false;
                if (trigger?.isConnected && !trigger.matches(":disabled"))
                  return trigger;
                return (
                  chapterAudioFooter.current?.querySelector<HTMLButtonElement>(
                    "[data-action=book-audio-settings]:enabled",
                  ) ?? false
                );
              }}
            >
              <DialogHeader>
                <DialogTitle ref={audioDialogHeading} tabIndex={-1}>
                  {t`本书音频设置`}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  <Trans>每本书独立保存制作方式、旁白音色与合成偏好。</Trans>
                </DialogDescription>
              </DialogHeader>
              {activeAudioDialog === "settings" && (
                <>
                  {bookSettingsError}
                  {audioSettingsFeedback}
                  {listening.settingsSaveFailed &&
                    settingsReady &&
                    bookSettings.snapshot?.preferences.mode !==
                      "multi_role" && (
                      <div
                        role="status"
                        className="flex items-center gap-2 border-b px-5 py-2 text-xs"
                      >
                        <Trans>
                          已按多角色收听，本书的默认朗读方式未能保存。
                        </Trans>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => setAudioMode("multi_role")}
                        >
                          <Trans>设为默认</Trans>
                        </Button>
                      </div>
                    )}
                  <ChapterAudioSettings
                    key={chapter.id}
                    {...audioSettingsProps}
                    listening={{
                      ...listening,
                      start: () => closeAudioDialogFor(listening.start),
                    }}
                  />
                </>
              )}
            </DialogContent>
          </Dialog>
        )}
        {!reader.readOnly && (
          <BookModeGuideDialog
            open={modeGuideOpen}
            currentMode={audioMode}
            llmConfigured={llmConfigured}
            busy={bookSettings.saving}
            onConfirm={handleConfirmBookModeGuide}
            onSkip={handleSkipBookModeGuide}
            onOpenLlmSettings={handleOpenLlmFromModeGuide}
          />
        )}
        {!reader.readOnly && (
          <div
            ref={chapterAudioFooter}
            data-slot="chapter-audio-footer"
            className="relative col-span-full row-start-2 min-w-0"
          >
            {(trackFeedback ||
              (!activeAudioDialog && audioSettingsFeedback)) && (
              <div className="absolute inset-x-2 bottom-full z-10 w-fit max-w-full divide-y rounded-lg border bg-popover shadow-sm">
                {trackFeedback}
                {!activeAudioDialog && audioSettingsFeedback}
              </div>
            )}
            {audio.desktop && !bookSettings.snapshot && (
              <div className="flex h-11 items-center">
                {!activeAudioDialog && bookSettingsError}
              </div>
            )}
            {inspectingOtherMode && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void afterPauseExit(() => setViewMode(null))}
              >
                <Trans>返回章节状态</Trans>
              </Button>
            )}
            {(!audio.desktop || bookSettings.snapshot) && (
              <ChapterAudioTrack
                chapterId={chapter.id}
                chapterTitle={chapter.title}
                queue={playbackQueue}
                nextAction={audio.desktop && renderWorkflowAction()}
                onViewRun={showAudioRun}
                audio={audio}
                narratorSelected={!!currentNarrator}
                settingsFailed={bookSettings.failed}
                settingsOpen={activeAudioDialog === "settings"}
                showSettingsHint={!!showSettingsHint}
                onOptions={handleOpenBookAudioSettings}
                onReturn={() =>
                  returnToPlayback(inCharacterCenter ? undefined : project.id)
                }
                onStart={startChapterAudio}
                checkOpen={activeAudioDialog === "check"}
                onCheck={(trigger) =>
                  void afterPauseExit(() => showAudioDialog("check", trigger))
                }
                listening={listening}
                player={player}
                selectedSegmentId={selected?.id ?? null}
                speakerColors={speakerColors}
                requestedPause={pauseObject}
                pauseContainer={pauseContainer}
                onPauseSelect={choosePause}
                onPauseCommitted={setPauseObject}
                pauseExitGuard={pauseExitGuard}
                pauseOperationGuard={pauseOperationGuard}
                pauseDirtyGuard={pauseDirtyGuard}
                onLocate={(range) => {
                  if (!audio.status?.arrangement.stale)
                    locateSourceRange(range, "audio");
                }}
              />
            )}
          </div>
        )}
      </div>
      {visible && manualAttribution?.source.chapterId === chapter.id && (
        <ManualAttributionDialog
          key={chapter.id}
          request={manualAttribution}
          characters={characters}
          onClose={() => {
            setManualAttribution(null);
            requestAnimationFrame(() =>
              viewport.current?.focus({ preventScroll: true }),
            );
          }}
          onSaved={async (revision) => {
            await saved(revision);
            if (manualAttribution.kind === "assign") {
              setSelected(null);
              setEvidence({
                chapterId: chapter.id,
                range: manualAttribution.range,
              });
            } else if (manualAttribution.kind === "undo") {
              setSelected(null);
              setEvidence(null);
            }
          }}
          returnFocus={() => viewport.current}
        />
      )}
      <ChapterStructureConfirm
        request={boundary}
        visible={visible}
        pending={!!structureOperation}
        onCancel={() => setBoundary(null)}
        onConfirm={(request) => {
          if (structure.snapshot()) return;
          structure.start({
            projectId: request.projectId,
            revision: request.revision,
            commandId: request.commandId,
            kind: "edit",
            edit: {
              kind: "boundary",
              correction: {
                sourceId: request.sourceId,
                line: request.line,
                include: request.include,
                title: null,
                volumeId: null,
              },
            },
            draftKey: null,
          });
          setBoundary(null);
        }}
      />
      <Dialog
        open={visible && !!splitReference}
        onOpenChange={(open) => {
          if (!open) {
            report("split");
            setSplitReference(null);
          }
        }}
      >
        <DialogContent
          scrollable="large"
          className="sm:data-[scrollable=large]:max-w-4xl"
        >
          <DialogHeader>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <DialogTitle>
                <Trans>分章方案</Trans>
              </DialogTitle>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  cleanupTrigger.current = rightPanelButton.current;
                  setSplitReference(null);
                  void cleanup.inspect();
                }}
              >
                <Trans>检查清洗项</Trans>
              </Button>
            </div>
          </DialogHeader>
          <DialogBody>
            {splitReference ? (
              <>
                {feedback("split")}
                <SplitProposal
                  reference={splitReference}
                  project={project}
                  disabled={ai.active || !!structureOperation}
                  operations={structure}
                  onChange={changed}
                  onLocate={(sourceId, line) =>
                    locateSource(sourceId, line, "split")
                  }
                />
              </>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
      <Dialog
        open={visible && !!cleanup.review}
        onOpenChange={(open) => {
          if (!open) cleanup.close();
        }}
      >
        <DialogContent
          scrollable="large"
          finalFocus={() =>
            cleanupTrigger.current?.isConnected ? cleanupTrigger.current : true
          }
        >
          <DialogHeader>
            <DialogTitle>
              <Trans>检查分章</Trans>
            </DialogTitle>
          </DialogHeader>
          {(inCleanupOperation ||
            cleanup.review === "loading" ||
            cleanup.review === "failed" ||
            (!structureOperation && cleanupOutdated)) && (
            <div className="flex shrink-0 flex-col gap-3 px-5 pt-4">
              {inCleanupOperation && (
                <StructureRecovery
                  operations={structure}
                  onRead={(next) => {
                    changed(next);
                    void cleanup.inspect();
                  }}
                />
              )}
              {cleanup.review === "loading" && (
                <p role="status" className="pb-4 text-sm text-muted-foreground">
                  <Trans>正在检查目录…</Trans>
                </p>
              )}
              {cleanup.review === "failed" && (
                <div className="pb-4">
                  <ActionFeedback message={t`无法读取分章检查结果。`}>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void cleanup.inspect()}
                    >
                      <Trans>重试读取</Trans>
                    </Button>
                  </ActionFeedback>
                </div>
              )}
              {!structureOperation && cleanupOutdated && (
                <ActionFeedback message={t`目录已更新，请重新检查后再确认。`}>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void cleanup.inspect()}
                  >
                    <Trans>重新检查</Trans>
                  </Button>
                </ActionFeedback>
              )}
            </div>
          )}
          {cleanupInspection && (
            <ChapterCleanupReview
              key={cleanupInspection.revision}
              inspection={cleanupInspection}
              sources={project.sources}
              mutating={!!structureOperation || cleanupOutdated}
              canCheckWithAi={!analysisUnavailable}
              onConfirm={(excludeIds, restoreIds) => {
                if (structure.snapshot() || cleanupOutdated) return;
                void afterPauseExit(() =>
                  structure.start({
                    projectId: project.id,
                    revision: cleanupInspection.revision,
                    commandId: crypto.randomUUID(),
                    kind: "edit",
                    edit: { kind: "chapter_cleanup", excludeIds, restoreIds },
                    draftKey: null,
                  }),
                );
              }}
              onCheckWithAi={() => {
                cleanup.close();
                startAiSplitCheck();
              }}
              onLocate={(target) => {
                cleanup.close();
                void afterPauseExit(async () => {
                  if (inCharacterCenter)
                    await mode?.navigateSection("chapters");
                  locateSource(target.sourceId, target.heading ?? 0);
                });
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {analysisBoundary && (
        <BoundaryEditor
          open
          onOpenChange={(open) => {
            if (!open) setAnalysisBoundary(null);
          }}
          projectId={project.id}
          chapterId={analysisBoundary.chapterId}
          segment={analysisBoundary.segment}
          snapshot={analysisBoundary.snapshot}
          onSaved={async () => {
            if (currentChapter.current === analysisBoundary.chapterId) {
              await saved();
              setSelected(null);
            } else {
              await commands.chapterAnalysisSnapshot(
                project.id,
                analysisBoundary.chapterId,
              );
            }
          }}
          onPendingChange={(pending) => {
            boundaryOperationPending.current = pending;
          }}
        />
      )}
      <VersionHistory
        open={visible && versionHistoryOpen}
        onOpenChange={setVersionHistoryOpen}
        projectId={project.id}
        chapters={project.chapters}
        characters={characters}
      />
    </main>
  );
}

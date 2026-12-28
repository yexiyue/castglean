import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  BookOpenIcon,
  FilesIcon,
  FileTextIcon,
  FileUploadIcon,
  LoaderCircleIcon,
  PlusIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import { PageShell } from "@/components/page-shell";
import { ImportDropzone } from "@/components/projects/import-dropzone";
import {
  type CompletedFileItem,
  ImportFileRow,
  type ImportRowStatus,
} from "@/components/projects/import-file-row";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@/components/ui/segmented-control";
import { toast } from "@/components/ui/toast";
import { useDragImport } from "@/hooks/use-drag-import";
import {
  commands,
  type FilePreview,
  type LocalProjectSnapshot_Serialize,
} from "@/lib/bindings";
import { stageCloneReview } from "@/lib/clone-application";
import { setupDestinationVisible } from "@/lib/clone-destination";
import { useDesktopSession } from "@/lib/desktop-session";
import { focusNeighborAfterRemoval } from "@/lib/focus-neighbor";
import {
  hasGarbledSamples,
  inferBookTitle,
  isSupportedEncoding,
  sortNumberedFiles,
  stripTxtExtension,
} from "@/lib/import-helpers";
import {
  desktop,
  type ImportRequest,
  type ImportSession,
  importModeLocked,
  useLocalProjects,
} from "@/lib/local-projects";
import { formatBytes } from "@/lib/models";
import { captureAnalyticsEvent } from "@/lib/telemetry";

type ImportMode = ImportSession["mode"];

type ActiveBatch = {
  completedBefore: CompletedFileItem[];
  files: FilePreview[];
  doneIds: Set<string>;
  mode: ImportMode;
  startedAsNewBook: boolean;
};

type QueueEntry =
  | {
      kind: "done";
      id: string;
      completed: CompletedFileItem;
      file?: FilePreview;
    }
  | {
      kind: "pending";
      id: string;
      file: FilePreview;
      pendingIndex: number;
      status: Exclude<ImportRowStatus, "done">;
    };

const importSchema = z
  .object({
    titleRequired: z.boolean(),
    title: z.string().trim().max(80),
  })
  .superRefine((data, ctx) => {
    if (data.titleRequired && data.title.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["title"],
        message: "required",
      });
    }
  });

function focusAfterRemoval(emptied: boolean, restoreFocus: () => void): void {
  if (emptied) {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("[data-import-choose]")?.focus();
    });
    return;
  }
  restoreFocus();
}

interface ImportModeSegmentedProps {
  value: ImportMode;
  disabled: boolean;
  allowSeparate: boolean;
  describedBy: string;
  fullWidth?: boolean;
  onChange: (value: ImportMode) => void;
}

function ImportModeSegmented({
  value,
  disabled,
  allowSeparate,
  describedBy,
  fullWidth = false,
  onChange,
}: ImportModeSegmentedProps) {
  const { t } = useLingui();
  const options: SegmentedControlOption<ImportMode>[] = [
    { value: "book", label: t`整本自动分章`, icon: <BookOpenIcon /> },
    {
      value: "chapters",
      label: t`每文件一章`,
      icon: <FileTextIcon />,
    },
  ];
  if (allowSeparate) {
    options.push({
      value: "separate",
      label: t`每文件一本书`,
      icon: <FilesIcon />,
    });
  }
  return (
    <SegmentedControl
      aria-label={t`TXT 导入方式`}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      fullWidth={fullWidth}
      onValueChange={onChange}
      options={options}
    />
  );
}

/**
 * 导入页：所有入口经 setImportRequest 导航到 /import，request 是进入时取走的一次性请求。
 * 导入会话、幂等命令与失败恢复都在 useLocalProjects 的会话里，离开页面不丢失。
 */
export function NovelImportPage({ request }: { request: ImportRequest }) {
  const { workspace } = useDesktopSession();
  const requestedDraft = request.draft;
  const handled = useRef(false);
  const { t } = useLingui();
  const formId = useId();
  const {
    setImportMode,
    upsertProject,
    draft,
    setDraft,
    loadError,
    importSession,
    updateImportSession,
    bindImportSession,
    prepareImportSelections,
  } = useLocalProjects();
  const navigate = useNavigate();
  const [current, setCurrent] = useState<LocalProjectSnapshot_Serialize | null>(
    null,
  );
  const [projectState, setProjectState] = useState<
    "loading" | "ready" | "failed"
  >(requestedDraft ? "loading" : "ready");
  const [session] = useState(() => importSession(requestedDraft));
  const pending = session.files;
  const appendTarget = session.mode === "separate" ? null : current;
  const titleRequired = !appendTarget && session.mode !== "separate";
  const form = useForm({
    resolver: zodResolver(importSchema),
    values: {
      titleRequired,
      title: appendTarget?.title ?? draft.title,
    },
  });
  const split = session.mode !== "chapters";
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [activeBatch, setActiveBatch] = useState<ActiveBatch | null>(null);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    fileId: string;
  } | null>(null);
  const [navigationBlocked, setNavigationBlocked] = useState(false);
  const importingRef = useRef(false);
  const finishSeparateCountRef = useRef<number | null>(null);
  const [refreshId, setRefreshId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!requestedDraft) return;
    let active = true;
    setCurrent(null);
    setProjectState("loading");
    void commands
      .localProjectSnapshot(requestedDraft)
      .then((next) => {
        if (active) {
          setCurrent(next);
          setProjectState("ready");
          upsertProject(next);
        }
      })
      .catch(() => {
        if (active) {
          setError(t`无法读取本地工程。`);
          setProjectState("failed");
        }
      });
    return () => {
      active = false;
    };
  }, [requestedDraft, t, upsertProject]);

  useBlocker({
    enableBeforeUnload: false,
    shouldBlockFn: ({ current: location, next }) => {
      const blocked =
        importingRef.current && location.pathname !== next.pathname;
      if (blocked && mounted.current) setNavigationBlocked(true);
      return blocked;
    },
  });

  function syncAutoTitle(nextFiles: FilePreview[]): void {
    if (appendTarget) return;
    setDraft((previous) => {
      const hasManualTitle =
        previous.title.trim().length > 0 &&
        previous.title !== session.autoTitle;
      if (hasManualTitle) return previous;
      const next = inferBookTitle(nextFiles);
      session.autoTitle = next;
      return previous.title === next ? previous : { ...previous, title: next };
    });
  }

  function commandId(operation: string, value: unknown): string {
    const key = JSON.stringify([operation, value]);
    let id = session.commandIds.get(key);
    if (!id) {
      id = crypto.randomUUID();
      session.commandIds.set(key, id);
    }
    return id;
  }

  function accept(next: LocalProjectSnapshot_Serialize): void {
    bindImportSession(session, next.id);
    upsertProject(next);
    if (mounted.current) setCurrent(next);
  }

  async function importSource(
    project: LocalProjectSnapshot_Serialize,
    file: FilePreview,
  ): Promise<number> {
    const importReq = session.operations[file.id] ?? {
      projectId: project.id,
      revision: project.revision,
      selectionId: file.id,
      encoding: file.encoding,
      split,
      commandId: commandId("import", [
        project.id,
        project.revision,
        file.id,
        file.encoding,
        split,
      ]),
    };
    session.operations[file.id] = importReq;
    try {
      return (await commands.localProjectImport(importReq)).revision;
    } catch (cause) {
      if (
        typeof cause === "string" &&
        [
          "conflict",
          "duplicate_source",
          "invalid_encoding",
          "invalid_rule",
          "too_large",
          "busy",
          "read_failed",
          "not_found",
          "invalid_format",
          "invalid_project",
          "cancelled",
        ].includes(cause)
      ) {
        delete session.operations[file.id];
      }
      throw cause;
    }
  }

  const failure = useCallback(
    (cause: unknown): string => {
      const code = typeof cause === "string" ? cause : "";
      switch (code) {
        case "invalid_format":
          return t`仅支持 TXT 文件，请检查拖入或选择的文件。`;
        case "invalid_encoding":
          return t`无法按所选编码读取，请选择其他编码。`;
        case "invalid_rule":
          return t`正则规则无效或超过限制。请使用不含前后向断言的规则。`;
        case "conflict":
          return t`工程已变化，请重新读取后重试。`;
        case "duplicate_source":
          return t`正文已导入，请移除此文件。`;
        case "too_large":
          return t`文件、正文范围或结果超过限制，请缩小范围。`;
        case "busy":
          return t`诊断正在使用草案，请先停止诊断。`;
        default:
          return t`操作未完成，已有草案仍保留。请检查文件和存储权限后重试。`;
      }
    },
    [t],
  );

  const operationPending = useRef(false);
  // 宿主侧仍在执行的导入：这些文件的操作标记在会话里保留到导入结束。
  const hostOperationsPending = Object.keys(session.operations).length > 0;
  // 全窗口接收：拖入高亮由 hook 维护，松开的路径与按钮选择走同一条校验与确认链路。
  const dragging = useDragImport((paths) => {
    // 操作进行中的拖放不产生导入也不报错，操作结束后可再次拖入。
    if (
      !paths.length ||
      operationPending.current ||
      hostOperationsPending ||
      projectState !== "ready"
    )
      return;
    void run(() => selectSources(() => commands.localSourceAccept(paths)));
  });

  async function run(action: () => Promise<void>): Promise<void> {
    if (!mounted.current || operationPending.current) return;
    operationPending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setError(failure(cause));
    } finally {
      operationPending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function openChapters(projectId: string) {
    return navigate({
      to: "/project/$id",
      params: { id: projectId },
      search: { section: "chapters" },
      replace: true,
    });
  }

  function openShelfWithToast(bookCount: number, firstProjectId?: string) {
    toast.add({
      type: "success",
      title: t`已导入 ${bookCount} 本书`,
      actionProps: firstProjectId
        ? {
            children: t`打开第一本书`,
            onClick: () => {
              void openChapters(firstProjectId);
            },
          }
        : undefined,
    });
    return navigate({
      to: "/",
      replace: true,
    });
  }

  function finishBatchIfEmpty(value: ImportSession): void {
    if (value.files.length) return;
    value.completed = [];
    value.bookDrafts = {};
    value.commandIds.clear();
    value.manualOrder = false;
    value.autoTitle = "";
    if (value.mode === "separate") value.mode = "book";
  }

  async function importFiles(
    title: string,
    files: FilePreview[],
  ): Promise<void> {
    captureAnalyticsEvent("import_submitted", {
      multiple: files.length > 1,
      append: !!appendTarget,
    });
    let project = current;
    let firstId = current?.id;
    const modeAtStart = session.mode;
    const completedBefore = [...session.completed];
    const totalBooksInBatch = completedBefore.length + files.length;
    const doneIds = new Set<string>(completedBefore.map((item) => item.id));
    let failed = false;
    let refreshFailed = false;
    importingRef.current = true;
    if (mounted.current) {
      setImporting(true);
      setFinishing(false);
      setNavigationBlocked(false);
      setActiveBatch({
        completedBefore,
        files: [...files],
        doneIds: new Set(doneIds),
        mode: modeAtStart,
        startedAsNewBook: !appendTarget,
      });
    }
    try {
      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        if (mounted.current) {
          setProgress({
            current: completedBefore.length + index + 1,
            total: totalBooksInBatch,
            fileId: file.id,
          });
        }
        let stage: "create" | "restore" | "commit" = "create";
        try {
          if (modeAtStart === "separate") {
            const existing = session.bookDrafts[file.id];
            const bookTitle =
              stripTxtExtension(file.filename) ||
              title ||
              file.filename.slice(0, 80);
            if (existing) stage = "restore";
            project = existing
              ? await commands.localProjectSnapshot(existing)
              : await commands.localProjectCreate(bookTitle, "");
            session.bookDrafts[file.id] = project.id;
          } else {
            project ??= await commands.localProjectCreate(
              title,
              draft.description,
            );
          }
          if (!firstId) firstId = project.id;
          if (project.id === firstId) accept(project);
          else upsertProject(project);
          stage = "commit";
          const revision = await importSource(project, file);
          project = { ...project, revision };
        } catch (cause) {
          if (cause !== "cancelled")
            captureAnalyticsEvent("import_failed", { stage });
          failed = true;
          updateImportSession(session, (value) => {
            value.errors[file.id] =
              typeof cause === "string" ? cause : "unknown";
          });
          if (mounted.current) {
            setExpandedIds((previous) => ({ ...previous, [file.id]: true }));
          }
          throw cause;
        }
        doneIds.add(file.id);
        if (mounted.current) {
          setActiveBatch((previous) =>
            previous ? { ...previous, doneIds: new Set(doneIds) } : previous,
          );
        }
        updateImportSession(session, (value) => {
          value.files = value.files.filter((f) => f.id !== file.id);
          value.completed.push({
            id: file.id,
            filename: file.filename,
            bytes: file.bytes,
            encoding: file.encoding,
          });
          delete value.errors[file.id];
          delete value.operations[file.id];
          finishBatchIfEmpty(value);
        });
        // The receipt is authoritative even if refreshing the book fails.
        try {
          project = await commands.localProjectSnapshot(project.id);
        } catch {
          refreshFailed = true;
          finishSeparateCountRef.current =
            modeAtStart === "separate" ? totalBooksInBatch : null;
          if (mounted.current) {
            if (project.id === firstId) setCurrent(project);
            setRefreshId(project.id);
            setProjectState("failed");
            setError(t`文件已导入，无法刷新工程。请重新读取工程。`);
          }
          return;
        }
        if (project.id === firstId) accept(project);
        else upsertProject(project);
        if (!mounted.current) return;
      }
    } finally {
      importingRef.current = false;
      if (mounted.current) {
        setImporting(false);
        setProgress(null);
        setNavigationBlocked(false);
        if (failed) {
          setActiveBatch(null);
          setFinishing(false);
        } else if (!refreshFailed) {
          setFinishing(true);
        }
      }
    }
    if (firstId) {
      session.autoTitle = "";
      setDraft({ title: "", description: "" });
      if (modeAtStart === "separate") {
        await openShelfWithToast(totalBooksInBatch, firstId);
      } else {
        if (request.kind === "open" && request.clone && !requestedDraft) {
          const ticket = stageCloneReview(
            workspace(firstId),
            firstId,
            request.clone,
          );
          await navigate({
            to: "/project/$id",
            params: { id: firstId },
            search: { section: "chapters" },
            state: { cloneReview: ticket },
            replace: true,
          });
        } else await openChapters(firstId);
      }
    }
  }

  /**
   * 按钮选择与拖放共用的接收路径：
   * 统一加入待确认队列，含数字编号且未手动调序时自动按自然数字序排列，并推断默认书名，
   * 方便用户确认或修改书名、编码和导入方式后再提交。
   */
  async function acceptSelected(selected: FilePreview[]): Promise<void> {
    if (!selected.length) return;
    captureAnalyticsEvent("import_preview_ready", {
      multiple: selected.length > 1,
    });
    const combined = [...session.files, ...selected];
    const nextFiles = session.manualOrder
      ? combined
      : sortNumberedFiles(combined);
    updateImportSession(session, (value) => {
      value.files = nextFiles;
    });
    syncAutoTitle(nextFiles);
  }

  async function selectSources(
    select: () => Promise<FilePreview[]>,
  ): Promise<void> {
    await prepareImportSelections();
    if (!mounted.current) return;
    const selected = await select().catch((cause: unknown) => {
      if (cause !== "cancelled")
        captureAnalyticsEvent("import_failed", { stage: "preview" });
      throw cause;
    });
    if (!mounted.current) {
      await Promise.all(
        selected.map((file) =>
          commands.localSourceRelease(file.id).catch(() => {}),
        ),
      );
      return;
    }
    await acceptSelected(selected);
  }

  // 进入页面时只消费「拖放」这一次性意图；文件选择器只由页面内的按钮触发，
  // 刷新或前进回到本页不会自己弹出来。
  useEffect(() => {
    if (handled.current || projectState !== "ready" || !desktop) return;
    handled.current = true;
    if (request.kind !== "drop") return;
    void run(() =>
      selectSources(() => commands.localSourceAccept(request.paths)),
    );
  });

  async function reloadProject(): Promise<void> {
    const id = refreshId ?? current?.id ?? requestedDraft;
    if (!id) return;
    const next = await commands.localProjectSnapshot(id);
    if (refreshId && id !== current?.id) upsertProject(next);
    else accept(next);
    setRefreshId(null);
    if (refreshId && !session.files.length) {
      const separateCount = finishSeparateCountRef.current;
      finishSeparateCountRef.current = null;
      setDraft({ title: "", description: "" });
      if (separateCount) {
        await openShelfWithToast(separateCount, current?.id ?? id);
      } else {
        await openChapters(current?.id ?? id);
      }
      return;
    }
    setProjectState("ready");
    updateImportSession(session, (value) => {
      for (const fileId of Object.keys(value.errors)) {
        if (value.errors[fileId] === "conflict") delete value.errors[fileId];
      }
    });
  }

  function moveFile(from: number, to: number): void {
    if (
      busy ||
      hostOperationsPending ||
      to < 0 ||
      to >= pending.length ||
      from === to
    )
      return;
    const movedId = pending[from].id;
    const nextFiles = [...pending];
    const [moved] = nextFiles.splice(from, 1);
    nextFiles.splice(to, 0, moved);
    updateImportSession(session, (value) => {
      value.manualOrder = true;
      value.files = nextFiles;
    });
    syncAutoTitle(nextFiles);
    if (to === 0 || to === nextFiles.length - 1) {
      const selector =
        to === 0
          ? `[data-move-down="${CSS.escape(movedId)}"]`
          : `[data-move-up="${CSS.escape(movedId)}"]`;
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(selector)?.focus();
      });
    }
  }

  function restoreNaturalOrder(): void {
    if (busy || hostOperationsPending || pending.length < 2) return;
    const sorted = sortNumberedFiles(pending);
    updateImportSession(session, (value) => {
      value.manualOrder = false;
      value.files = sorted;
    });
    syncAutoTitle(sorted);
  }

  function changeFileEncoding(file: FilePreview, encoding: string): void {
    if (busy || session.operations[file.id] || !isSupportedEncoding(encoding))
      return;
    // 切换编码后保持当前文件展开，方便核对新预览或点击「应用到全部」。
    setExpandedIds((previous) => ({ ...previous, [file.id]: true }));
    void run(async () => {
      try {
        const next = await commands.localSourcePreview(file.id, encoding);
        updateImportSession(session, (value) => {
          value.files = value.files.map((item) =>
            item.id === file.id ? next : item,
          );
          delete value.errors[file.id];
        });
      } catch (cause) {
        updateImportSession(session, (value) => {
          value.errors[file.id] = typeof cause === "string" ? cause : "unknown";
        });
        throw cause;
      }
    });
  }

  function applyEncodingToAll(encoding: string): void {
    if (busy || hostOperationsPending || !isSupportedEncoding(encoding)) return;
    const targets = pending.filter(
      (file) => file.encoding !== encoding && !session.operations[file.id],
    );
    if (!targets.length) return;
    void run(async () => {
      const results = await Promise.allSettled(
        targets.map(async (file) => ({
          id: file.id,
          preview: await commands.localSourcePreview(file.id, encoding),
        })),
      );
      const updated = new Map<string, FilePreview>();
      const failed = new Map<string, string>();
      let firstCause: unknown = null;
      results.forEach((result, index) => {
        const target = targets[index];
        if (result.status === "fulfilled") {
          updated.set(result.value.id, result.value.preview);
        } else {
          if (firstCause === null) firstCause = result.reason;
          failed.set(
            target.id,
            typeof result.reason === "string" ? result.reason : "unknown",
          );
        }
      });
      updateImportSession(session, (value) => {
        value.files = value.files.map((file) => updated.get(file.id) ?? file);
        for (const id of updated.keys()) delete value.errors[id];
        for (const [id, code] of failed) value.errors[id] = code;
      });
      if (failed.size > 0 && mounted.current) {
        setExpandedIds((previous) => {
          const next = { ...previous };
          for (const id of failed.keys()) next[id] = true;
          return next;
        });
      }
      if (firstCause !== null) throw firstCause;
    });
  }

  function removeFile(file: FilePreview, origin: HTMLElement | null): void {
    if (busy || session.operations[file.id]) return;
    const restoreFocus = focusNeighborAfterRemoval(origin);
    let removed = false;
    let emptied = false;
    void run(async () => {
      await commands.localSourceRelease(file.id);
      const nextFiles = session.files.filter((item) => item.id !== file.id);
      emptied = nextFiles.length === 0;
      removed = true;
      updateImportSession(session, (value) => {
        value.files = nextFiles;
        delete value.errors[file.id];
        delete value.bookDrafts[file.id];
        finishBatchIfEmpty(value);
      });
      setExpandedIds((previous) => {
        if (!(file.id in previous)) return previous;
        const next = { ...previous };
        delete next[file.id];
        return next;
      });
      if (emptied && !appendTarget) {
        setDraft({ title: "", description: "" });
      } else {
        syncAutoTitle(nextFiles);
      }
    }).then(() => {
      if (removed) focusAfterRemoval(emptied, restoreFocus);
    });
  }

  function clearPending(origin: HTMLElement | null): void {
    if (busy || hostOperationsPending || !pending.length) return;
    const restoreFocus = focusNeighborAfterRemoval(origin);
    const snapshot = [...pending];
    let cleared = false;
    let emptied = false;
    void run(async () => {
      await Promise.all(
        snapshot.map((file) => commands.localSourceRelease(file.id)),
      );
      const released = new Set(snapshot.map((file) => file.id));
      const nextFiles = session.files.filter((file) => !released.has(file.id));
      emptied = nextFiles.length === 0;
      cleared = true;
      updateImportSession(session, (value) => {
        value.files = nextFiles;
        for (const id of released) {
          delete value.errors[id];
          delete value.bookDrafts[id];
        }
        finishBatchIfEmpty(value);
      });
      setExpandedIds({});
      if (emptied && !appendTarget) {
        setDraft({ title: "", description: "" });
      } else {
        syncAutoTitle(nextFiles);
      }
    }).then(() => {
      if (cleared) focusAfterRemoval(emptied, restoreFocus);
    });
  }

  useEffect(() => {
    if (projectState === "ready") setupDestinationVisible("import_first_book");
  }, [projectState]);
  const ready = projectState === "ready" && !busy;
  const modeLocked = importModeLocked(session);
  const allowSeparate =
    !requestedDraft && (!current || session.mode === "separate");

  // 统一队列模型：导入中与收尾期固定按批次原始顺序原地更新状态，条目不会逐个消失或闪回空态。
  const queueEntries: QueueEntry[] = (() => {
    if (activeBatch) {
      const entries: QueueEntry[] = activeBatch.completedBefore.map((item) => ({
        kind: "done",
        id: item.id,
        completed: item,
      }));
      for (const file of activeBatch.files) {
        if (finishing || activeBatch.doneIds.has(file.id)) {
          entries.push({
            kind: "done",
            id: file.id,
            completed: {
              id: file.id,
              filename: file.filename,
              bytes: file.bytes,
              encoding: file.encoding,
            },
            file,
          });
        } else {
          const pendingIndex = pending.findIndex((item) => item.id === file.id);
          const status: Exclude<ImportRowStatus, "done"> =
            importing && progress?.fileId === file.id
              ? "importing"
              : session.errors[file.id]
                ? "failed"
                : "queued";
          entries.push({
            kind: "pending",
            id: file.id,
            file,
            pendingIndex: Math.max(pendingIndex, 0),
            status,
          });
        }
      }
      return entries;
    }
    return [
      ...session.completed.map(
        (item): QueueEntry => ({
          kind: "done",
          id: item.id,
          completed: item,
        }),
      ),
      ...pending.map(
        (file, pendingIndex): QueueEntry => ({
          kind: "pending",
          id: file.id,
          file,
          pendingIndex,
          status: session.errors[file.id] ? "failed" : "queued",
        }),
      ),
    ];
  })();

  const hasQueue = queueEntries.length > 0;
  const doneCount = queueEntries.filter(
    (entry) => entry.kind === "done",
  ).length;
  const totalCount = queueEntries.length;
  const progressPercent =
    totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
  const showTargetOrTitle =
    Boolean(appendTarget) ||
    (hasQueue && (activeBatch?.mode ?? session.mode) !== "separate");
  const showAppendBanner =
    Boolean(appendTarget) && !activeBatch?.startedAsNewBook;
  const totalBytes = queueEntries.reduce(
    (sum, entry) =>
      sum + (entry.kind === "done" ? entry.completed.bytes : entry.file.bytes),
    0,
  );
  const garbledCount = pending.filter((file) =>
    hasGarbledSamples(file.samples),
  ).length;
  const canRestoreNaturalOrder =
    session.manualOrder &&
    !importing &&
    !finishing &&
    pending.length > 1 &&
    sortNumberedFiles(pending).some(
      (file, index) => file.id !== pending[index]?.id,
    );
  // 文件级失败已写在所属文件下方；同一个原因不在页面顶部再报一次。
  const inlineError =
    error !== null &&
    pending.some(
      (file) =>
        session.errors[file.id] && failure(session.errors[file.id]) === error,
    );

  function describeImportMode(): string {
    let base: string;
    if (session.mode === "separate") {
      base = t`每个文件单独成书，书名取自文件名，自动分章。`;
    } else if (session.mode === "chapters") {
      base = appendTarget
        ? t`追加到这本书，每个文件作为一章。`
        : t`所有文件并入同一本书，每个文件作为一章。`;
    } else {
      base = appendTarget
        ? t`追加到这本书，按标题自动分章。`
        : t`所有文件并入同一本书，按标题自动分章。`;
    }
    if (modeLocked) {
      return `${base} ${t`当前批次已开始，完成后才可更改导入方式。`}`;
    }
    return base;
  }

  function renderSubmitLabel() {
    if (finishing) {
      return <Trans>正在打开…</Trans>;
    }
    if (!importing) {
      return <Trans>导入 {{ count: pending.length }} 个文件</Trans>;
    }
    if (progress && progress.total > 1) {
      return (
        <Trans>
          正在导入 {{ current: progress.current }}/{{ total: progress.total }}…
        </Trans>
      );
    }
    return <Trans>正在导入…</Trans>;
  }

  const modeHint = describeImportMode();
  const showTopError =
    (Boolean(error) || loadError) && !dragging && !inlineError;
  const showReload =
    projectState === "failed" ||
    Object.values(session.errors).includes("conflict");

  function chooseFiles(): void {
    void run(() => selectSources(commands.localSourceSelect));
  }

  const feedbackBanner = (
    <>
      {navigationBlocked && importing && (
        <Alert role="status">
          <LoaderCircleIcon
            aria-hidden="true"
            className="motion-safe:animate-spin"
          />
          <AlertDescription>
            <Trans>正在导入文件，当前批次完成后即可离开。</Trans>
          </AlertDescription>
        </Alert>
      )}
      {showTopError && (
        <Alert variant="destructive">
          <AlertDescription>
            {error ?? t`无法读取恢复草案，原记录已保留。`}
          </AlertDescription>
        </Alert>
      )}
      {showReload && (
        <Button
          type="button"
          variant="outline"
          className={!hasQueue ? "self-center" : "self-start"}
          disabled={busy}
          onClick={() => void run(reloadProject)}
        >
          <Trans>重新读取工程</Trans>
        </Button>
      )}
    </>
  );

  return (
    <PageShell
      fill="scroll"
      headerAlign="centered"
      title={t`导入小说`}
      description={t`选择或拖入 TXT，导入后可按单音色快速听书或启用多角色演播。`}
      actions={
        <>
          {current?.sources.length ? (
            <Button
              variant="ghost"
              disabled={busy || finishing}
              onClick={() => void openChapters(current.id)}
            >
              <Trans>返回章节</Trans>
            </Button>
          ) : null}
          {(pending.length > 0 || importing || finishing) && (
            // 主操作经 form 属性关联页面内的表单：文件再多也不用滚到底部才能提交。
            <Button
              type="submit"
              form={formId}
              disabled={importing || finishing || !ready}
            >
              {(importing || finishing) && (
                <LoaderCircleIcon
                  data-icon="inline-start"
                  className="motion-safe:animate-spin"
                />
              )}
              {renderSubmitLabel()}
            </Button>
          )}
        </>
      }
    >
      {!desktop ? (
        <div className="mx-auto w-full max-w-6xl px-6 py-12">
          <BrowserPreviewGuide
            summary={<Trans>导入小说需要桌面应用。</Trans>}
          />
        </div>
      ) : !hasQueue ? (
        <div className="flex min-h-full w-full flex-col items-center justify-center px-5 py-10">
          <div className="flex w-full max-w-xl flex-col gap-4">
            {feedbackBanner}
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              {appendTarget && (
                <div className="flex items-center justify-center gap-2 border-b border-border/70 bg-muted/25 px-5 py-2.5 text-sm">
                  <span className="text-muted-foreground">
                    <Trans comment="追加文件的目标书籍">导入到</Trans>
                  </span>
                  <span
                    className="min-w-0 truncate font-medium text-foreground"
                    title={appendTarget.title}
                  >
                    {appendTarget.title}
                  </span>
                </div>
              )}
              <ImportDropzone disabled={!ready} onChoose={chooseFiles} />
              <div className="flex flex-col gap-2.5 border-t border-border/70 bg-muted/20 px-5 py-4">
                <ImportModeSegmented
                  value={session.mode}
                  disabled={busy || projectState !== "ready" || modeLocked}
                  allowSeparate={allowSeparate}
                  describedBy={`${formId}-mode-description`}
                  fullWidth
                  onChange={(mode) => setImportMode(session, mode)}
                />
                <p
                  id={`${formId}-mode-description`}
                  className="text-center text-xs text-muted-foreground"
                >
                  {modeHint}
                </p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6">
          {feedbackBanner}
          <form
            id={formId}
            className="flex flex-col gap-6"
            onSubmit={form.handleSubmit(({ title }) => {
              if (!pending.length) return;
              void run(async () => {
                await importFiles(title, pending);
              });
            })}
          >
            <div className="flex flex-col gap-4">
              {showTargetOrTitle &&
                (showAppendBanner && appendTarget ? (
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">
                      <Trans comment="追加文件的目标书籍">导入到</Trans>
                    </span>
                    <span
                      className="min-w-0 truncate font-medium text-foreground"
                      title={appendTarget.title}
                    >
                      {appendTarget.title}
                    </span>
                  </div>
                ) : (
                  <Controller
                    control={form.control}
                    name="title"
                    render={({ field, fieldState }) => (
                      <Field data-invalid={fieldState.invalid}>
                        <FieldLabel htmlFor={`${formId}-title`}>
                          <Trans>书名</Trans>
                        </FieldLabel>
                        <Input
                          name={field.name}
                          value={field.value}
                          ref={field.ref}
                          onBlur={field.onBlur}
                          id={`${formId}-title`}
                          maxLength={80}
                          disabled={busy || finishing}
                          aria-invalid={fieldState.invalid}
                          aria-describedby={
                            fieldState.invalid
                              ? `${formId}-title-error`
                              : undefined
                          }
                          onChange={(event) => {
                            field.onChange(event);
                            setDraft((previous) => ({
                              ...previous,
                              title: event.target.value,
                            }));
                          }}
                        />
                        {fieldState.invalid && (
                          <FieldError id={`${formId}-title-error`}>
                            <Trans>请输入书名。</Trans>
                          </FieldError>
                        )}
                      </Field>
                    )}
                  />
                ))}
              <Field>
                <FieldTitle>
                  <Trans comment="模式下拉的可见标签">TXT 导入方式</Trans>
                </FieldTitle>
                <ImportModeSegmented
                  value={activeBatch?.mode ?? session.mode}
                  disabled={
                    busy || finishing || projectState !== "ready" || modeLocked
                  }
                  allowSeparate={allowSeparate}
                  describedBy={`${formId}-mode-description`}
                  onChange={(mode) => setImportMode(session, mode)}
                />
                <p
                  id={`${formId}-mode-description`}
                  className="text-xs text-muted-foreground"
                >
                  {modeHint}
                </p>
              </Field>
            </div>
            <section
              aria-labelledby={`${formId}-queue-heading`}
              className="flex flex-col gap-3 border-t border-border pt-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id={`${formId}-queue-heading`}
                    className="text-sm font-medium tabular-nums"
                  >
                    {importing || finishing ? (
                      <Trans>
                        已导入 {{ done: doneCount }} / {{ total: totalCount }}
                      </Trans>
                    ) : doneCount > 0 ? (
                      <Trans>
                        {{ count: totalCount }} 个文件（已导入{" "}
                        {{ done: doneCount }}）
                      </Trans>
                    ) : (
                      <Trans>{{ count: totalCount }} 个文件</Trans>
                    )}
                  </h2>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatBytes(totalBytes)}
                  </span>
                  {!importing && !finishing && garbledCount > 0 && (
                    <Badge variant="warning">
                      <TriangleAlertIcon data-icon="inline-start" />
                      <Trans>{{ count: garbledCount }} 个疑似乱码</Trans>
                    </Badge>
                  )}
                </div>
                {!importing && !finishing && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canRestoreNaturalOrder && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy || hostOperationsPending}
                        onClick={restoreNaturalOrder}
                      >
                        <Trans>按编号排序</Trans>
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-import-choose=""
                      disabled={!ready}
                      onClick={chooseFiles}
                    >
                      <PlusIcon data-icon="inline-start" />
                      <Trans>添加文件</Trans>
                    </Button>
                    {pending.length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy || hostOperationsPending}
                        onClick={(event) => clearPending(event.currentTarget)}
                      >
                        <Trans comment="清空待导入文件列表">清空</Trans>
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {(importing || finishing) && (
                <Progress aria-label={t`导入进度`} value={progressPercent} />
              )}
              <ol className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-card">
                {queueEntries.map((entry, index) => {
                  if (entry.kind === "done") {
                    return (
                      <ImportFileRow
                        key={entry.id}
                        formId={formId}
                        completed={entry.completed}
                        file={entry.file}
                        index={index}
                        total={totalCount}
                        split={split}
                        status="done"
                        expanded={false}
                        busy={busy}
                        locked
                        hostPending={hostOperationsPending}
                        allMatchEncoding
                        errorMessage={null}
                        retryUnconfirmed={false}
                        onExpandedChange={() => {}}
                        onMove={moveFile}
                        onChangeEncoding={changeFileEncoding}
                        onApplyEncodingToAll={applyEncodingToAll}
                        onRemove={removeFile}
                      />
                    );
                  }
                  const { file, pendingIndex, status } = entry;
                  const failureCode = session.errors[file.id];
                  const garbled = hasGarbledSamples(file.samples);
                  const autoExpand =
                    (!importing && !finishing && totalCount === 1) ||
                    garbled ||
                    Boolean(failureCode);
                  return (
                    <ImportFileRow
                      key={file.id}
                      formId={formId}
                      file={file}
                      index={index}
                      total={totalCount}
                      pendingIndex={pendingIndex}
                      pendingTotal={pending.length}
                      split={split}
                      status={status}
                      batchRunning={importing || finishing}
                      expanded={
                        status === "importing"
                          ? Boolean(expandedIds[file.id])
                          : (expandedIds[file.id] ?? autoExpand)
                      }
                      busy={busy}
                      locked={Boolean(session.operations[file.id])}
                      hostPending={hostOperationsPending}
                      allMatchEncoding={pending.every(
                        (item) => item.encoding === file.encoding,
                      )}
                      errorMessage={failureCode ? failure(failureCode) : null}
                      retryUnconfirmed={Boolean(session.operations[file.id])}
                      onExpandedChange={(open) =>
                        setExpandedIds((previous) => ({
                          ...previous,
                          [file.id]: open,
                        }))
                      }
                      onMove={moveFile}
                      onChangeEncoding={changeFileEncoding}
                      onApplyEncodingToAll={applyEncodingToAll}
                      onRemove={removeFile}
                    />
                  );
                })}
              </ol>
            </section>
          </form>
        </div>
      )}
      {desktop && dragging ? (
        // 纯拖拽反馈层：不拦截指针，拖放结束（drop/leave）即由 hook 摘除。
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-foreground/30"
        >
          <div className="rounded-xl border-2 border-dashed border-ring/70 bg-card px-8 py-6 text-center shadow-lg">
            <FileUploadIcon className="mx-auto size-6" />
            <p className="mt-2 text-sm font-medium">
              <Trans comment="拖放悬停提示">松开以导入 TXT</Trans>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <Trans comment="拖放悬停格式提示">仅支持 .txt 文件</Trans>
            </p>
          </div>
        </div>
      ) : null}
    </PageShell>
  );
}

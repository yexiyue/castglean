import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  CheckIcon,
  FileTextIcon,
  FileUploadIcon,
  LoaderCircleIcon,
} from "@/components/icons";
import { PageShell } from "@/components/page-shell";
import { ImportDropzone } from "@/components/projects/import-dropzone";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { NativeSelect } from "@/components/ui/native-select";
import { useDragImport } from "@/hooks/use-drag-import";
import {
  commands,
  type FilePreview,
  type LocalProjectSnapshot_Serialize,
} from "@/lib/bindings";
import { formatBytes } from "@/lib/models";
import {
  desktop,
  importModeLocked,
  type ImportRequest,
  useLocalProjects,
} from "@/lib/local-projects";

const importSchema = z.object({
  title: z.string().trim().min(1).max(80),
  files: z.array(
    z.object({ id: z.string(), encoding: z.enum(["utf-8", "gb18030", "gbk"]) }),
  ),
});

/**
 * 导入页：所有入口经 setImportRequest 导航到 /import，request 是进入时取走的一次性请求。
 * 导入会话、幂等命令与失败恢复都在 useLocalProjects 的会话里，离开页面不丢失。
 */
export function NovelImportPage({ request }: { request: ImportRequest }) {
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
  const form = useForm({
    resolver: zodResolver(importSchema),
    values: {
      title: current?.title ?? draft.title,
      files: pending.map(({ id, encoding }) => ({
        id,
        encoding: encoding as "utf-8" | "gb18030" | "gbk",
      })),
    },
  });
  const split = session.mode !== "chapters";
  function setPending(update: (files: FilePreview[]) => FilePreview[]) {
    updateImportSession(session, (value) => {
      value.files = update(value.files);
    });
  }
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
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
    shouldBlockFn: ({ current: location, next }) =>
      importingRef.current && location.pathname !== next.pathname,
  });

  function commandId(operation: string, value: unknown) {
    const key = JSON.stringify([operation, value]);
    let id = session.commandIds.get(key);
    if (!id) {
      id = crypto.randomUUID();
      session.commandIds.set(key, id);
    }
    return id;
  }
  function accept(next: LocalProjectSnapshot_Serialize) {
    bindImportSession(session, next.id);
    upsertProject(next);
    if (mounted.current) setCurrent(next);
  }
  async function importSource(
    project: LocalProjectSnapshot_Serialize,
    file: FilePreview,
  ) {
    const request = session.operations[file.id] ?? {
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
    session.operations[file.id] = request;
    try {
      await commands.localProjectImport(request);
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
    return commands.localProjectSnapshot(project.id);
  }
  const failure = useCallback(
    (cause: unknown) => {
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
  async function run(action: () => Promise<void>) {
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

  function finishBatchIfEmpty(value: typeof session) {
    if (value.files.length) return;
    value.completed = [];
    value.bookDrafts = {};
    value.commandIds.clear();
    if (value.mode === "separate") value.mode = "book";
  }

  async function importFiles(title: string, files: FilePreview[]) {
    let project = current;
    let firstId = current?.id;
    importingRef.current = true;
    if (mounted.current) setImporting(true);
    try {
      for (const file of files) {
        if (session.mode === "separate") {
          const existing = session.bookDrafts[file.id];
          project = existing
            ? await commands.localProjectSnapshot(existing)
            : await commands.localProjectCreate(
                file.filename
                  .replace(/\.txt$/i, "")
                  .slice(0, 80)
                  .trim() || title,
                "",
              );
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
        try {
          project = await importSource(project, file);
        } catch (cause) {
          updateImportSession(session, (value) => {
            value.errors[file.id] =
              typeof cause === "string" ? cause : "unknown";
          });
          throw cause;
        }
        if (project.id === firstId) accept(project);
        else upsertProject(project);
        updateImportSession(session, (value) => {
          value.files = value.files.filter((f) => f.id !== file.id);
          value.completed.push({
            id: file.id,
            filename: file.filename,
          });
          delete value.errors[file.id];
          delete value.operations[file.id];
          finishBatchIfEmpty(value);
        });
        if (!mounted.current) return;
      }
    } finally {
      importingRef.current = false;
      if (mounted.current) setImporting(false);
    }
    if (firstId) {
      setDraft({ title: "", description: "" });
      await openChapters(firstId);
    }
  }

  /** 按钮选择与拖放共用的接收路径：追加待确认文件并按首个文件名自动填工程名。 */
  async function acceptSelected(selected: FilePreview[]) {
    setPending((files) => [...files, ...selected]);
    if (!current && !draft.title.trim() && selected[0])
      setDraft((d) => ({
        ...d,
        title: selected[0].filename.replace(/\.txt$/i, "").slice(0, 80),
      }));
    const [file] = selected;
    if (
      !current &&
      !requestedDraft &&
      session.mode === "book" &&
      !pending.length &&
      selected.length === 1 &&
      file.encoding.toLowerCase() === "utf-8" &&
      file.samples.every((sample) => !sample.includes("�"))
    ) {
      const title =
        draft.title.trim() ||
        file.filename
          .replace(/\.txt$/i, "")
          .slice(0, 80)
          .trim();
      if (title) await importFiles(title, selected);
    }
  }

  async function selectSources(select: () => Promise<FilePreview[]>) {
    await prepareImportSelections();
    if (!mounted.current) return;
    const selected = await select();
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

  async function reloadProject() {
    const id = current?.id ?? requestedDraft;
    if (!id) return;
    const next = await commands.localProjectSnapshot(id);
    accept(next);
    setProjectState("ready");
    updateImportSession(session, (value) => {
      for (const fileId of Object.keys(value.errors)) {
        if (value.errors[fileId] === "conflict") delete value.errors[fileId];
      }
    });
  }

  const ready = projectState === "ready" && !busy;
  const bound = pending.length > 0 || !!current;
  // 文件级失败已写在所属文件下方；同一个原因不在页面顶部再报一次。
  const inlineError =
    error !== null &&
    pending.some(
      (file) =>
        session.errors[file.id] && failure(session.errors[file.id]) === error,
    );
  const modeHint =
    session.mode === "separate"
      ? t`每个文件单独成书，书名取自文件名，并按标题自动分章。`
      : session.mode === "chapters"
        ? current
          ? t`追加到这本书，每个文件作为一章，不再分章。`
          : t`所有文件并入同一本书，每个文件作为一章，不再分章。`
        : current
          ? t`追加到这本书，并按标题自动分章。`
          : t`所有文件并入同一本书，并按标题自动分章。`;

  return (
    <PageShell
      fill="scroll"
      title={t`导入小说`}
      description={t`选择或拖入 TXT，确认编码后导入。`}
      actions={
        <>
          {current?.sources.length ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void openChapters(current.id)}
            >
              <Trans>返回章节</Trans>
            </Button>
          ) : null}
          {pending.length > 0 && (
            // 主操作经 form 属性关联页面内的表单：文件再多也不用滚到底部才能提交。
            <Button type="submit" form={formId} disabled={importing || !ready}>
              {importing && (
                <LoaderCircleIcon
                  data-icon="inline-start"
                  className="motion-safe:animate-spin"
                />
              )}
              {importing ? (
                <Trans>正在导入…</Trans>
              ) : (
                <Trans>导入 {{ count: pending.length }} 个文件</Trans>
              )}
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
      ) : (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-5">
          {(error || loadError) && !dragging && !inlineError && (
            <Alert variant="destructive">
              <AlertDescription>
                {error ?? t`无法读取恢复草案，原记录已保留。`}
              </AlertDescription>
            </Alert>
          )}
          {(projectState === "failed" ||
            Object.values(session.errors).includes("conflict")) && (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={busy}
              onClick={() => void run(reloadProject)}
            >
              <Trans>重新读取工程</Trans>
            </Button>
          )}
          <ImportDropzone
            compact={bound}
            disabled={!ready}
            onChoose={() =>
              void run(() => selectSources(commands.localSourceSelect))
            }
          />
          <form
            id={formId}
            className="flex flex-col gap-6"
            onSubmit={form.handleSubmit(({ title }) => {
              void run(async () => {
                await importFiles(title, pending);
              });
            })}
          >
            <FieldGroup layout="responsive-pair">
              {current ? (
                <Field>
                  <FieldTitle>
                    <Trans comment="追加文件的目标书籍">导入到</Trans>
                  </FieldTitle>
                  <p className="min-w-0 truncate text-sm" title={current.title}>
                    {current.title}
                  </p>
                </Field>
              ) : pending.length > 0 && session.mode !== "separate" ? (
                <Controller
                  control={form.control}
                  name="title"
                  render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid}>
                      <FieldLabel htmlFor={`${formId}-title`}>
                        <Trans>工程名称</Trans>
                      </FieldLabel>
                      <Input
                        name={field.name}
                        value={field.value}
                        ref={field.ref}
                        onBlur={field.onBlur}
                        id={`${formId}-title`}
                        maxLength={80}
                        disabled={busy}
                        aria-invalid={fieldState.invalid}
                        aria-describedby={
                          fieldState.invalid
                            ? `${formId}-title-error`
                            : undefined
                        }
                        onChange={(e) => {
                          field.onChange(e);
                          setDraft((d) => ({
                            ...d,
                            title: e.target.value,
                          }));
                        }}
                      />
                      {fieldState.invalid && (
                        <FieldError id={`${formId}-title-error`}>
                          <Trans>请输入工程名称。</Trans>
                        </FieldError>
                      )}
                    </Field>
                  )}
                />
              ) : null}
              <Field>
                <FieldLabel htmlFor={`${formId}-mode`}>
                  <Trans comment="模式下拉的可见标签">TXT 导入方式</Trans>
                </FieldLabel>
                <NativeSelect
                  id={`${formId}-mode`}
                  aria-describedby={`${formId}-mode-description`}
                  value={session.mode}
                  disabled={
                    busy ||
                    projectState !== "ready" ||
                    importModeLocked(session)
                  }
                  onChange={(e) => setImportMode(session, e.target.value)}
                >
                  {(!current || session.mode === "separate") && (
                    <option value="separate">{t`每个文件单独成书`}</option>
                  )}
                  <option value="book">{t`整本小说，自动分章`}</option>
                  <option value="chapters">{t`每个文件作为一章`}</option>
                </NativeSelect>
                <FieldDescription id={`${formId}-mode-description`}>
                  {modeHint}
                </FieldDescription>
              </Field>
            </FieldGroup>
            {session.completed.length > 0 && (
              <div className="flex flex-col gap-1">
                {session.completed.map(({ id, filename }) => (
                  <p
                    key={id}
                    className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
                  >
                    <CheckIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="wrap-anywhere">
                      <Trans>已导入：{filename}</Trans>
                    </span>
                  </p>
                ))}
              </div>
            )}
            {pending.length > 0 && (
              <div className="flex flex-col">
                {pending.map((file, index) => {
                  const failureCode = session.errors[file.id];
                  return (
                    <Fragment key={file.id}>
                      {index > 0 && <ItemSeparator />}
                      <Item className="gap-x-3 px-0 py-3">
                        <ItemMedia variant="icon">
                          <FileTextIcon
                            aria-hidden="true"
                            className="text-muted-foreground"
                          />
                        </ItemMedia>
                        <ItemContent className="min-w-0">
                          <ItemTitle className="w-full min-w-0">
                            {/* 确认导入前要看全文件名：长名换行，不截断。 */}
                            <span className="wrap-anywhere">
                              {file.filename}
                            </span>
                          </ItemTitle>
                          <ItemDescription>
                            {formatBytes(file.bytes)}
                            {" · "}
                            {failureCode ? (
                              <span className="text-destructive">
                                <Trans>未完成</Trans>
                              </span>
                            ) : (
                              <Trans>待导入</Trans>
                            )}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Controller
                            control={form.control}
                            name={`files.${index}.encoding`}
                            render={({ field }) => (
                              <NativeSelect
                                ref={field.ref}
                                name={field.name}
                                onBlur={field.onBlur}
                                aria-label={t`${file.filename} 的 TXT 字符编码`}
                                aria-invalid={!!failureCode}
                                aria-describedby={
                                  failureCode
                                    ? `${formId}-file-${index}-error`
                                    : undefined
                                }
                                value={field.value}
                                disabled={busy || !!session.operations[file.id]}
                                onChange={(e) => {
                                  const encoding = e.target.value;
                                  field.onChange(encoding);
                                  void run(async () => {
                                    try {
                                      const next =
                                        await commands.localSourcePreview(
                                          file.id,
                                          encoding,
                                        );
                                      updateImportSession(session, (value) => {
                                        value.files = value.files.map((f) =>
                                          f.id === file.id ? next : f,
                                        );
                                        delete value.errors[file.id];
                                      });
                                    } catch (cause) {
                                      form.setValue(
                                        `files.${index}.encoding`,
                                        file.encoding as
                                          | "utf-8"
                                          | "gb18030"
                                          | "gbk",
                                      );
                                      updateImportSession(session, (value) => {
                                        value.errors[file.id] =
                                          typeof cause === "string"
                                            ? cause
                                            : "unknown";
                                      });
                                      throw cause;
                                    }
                                  });
                                }}
                              >
                                <option value="utf-8">UTF-8</option>
                                <option value="gb18030">GB18030</option>
                                <option value="gbk">GBK</option>
                              </NativeSelect>
                            )}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={t`移除 ${file.filename}`}
                            disabled={busy || !!session.operations[file.id]}
                            onClick={() =>
                              void run(async () => {
                                await commands.localSourceRelease(file.id);
                                updateImportSession(session, (value) => {
                                  value.files = value.files.filter(
                                    (f) => f.id !== file.id,
                                  );
                                  delete value.errors[file.id];
                                  delete value.bookDrafts[file.id];
                                  finishBatchIfEmpty(value);
                                });
                              })
                            }
                          >
                            <Trans comment="移除尚未导入的 TXT">移除</Trans>
                          </Button>
                        </ItemActions>
                        <ItemFooter>
                          <div className="flex w-full flex-col gap-3">
                            {failureCode && (
                              <p
                                id={`${formId}-file-${index}-error`}
                                role="alert"
                                className="text-sm text-destructive"
                              >
                                {failure(failureCode)}
                                {session.operations[file.id] && (
                                  <Trans>
                                    请重试以确认上次导入结果；确认前不能更改编码或移除文件。
                                  </Trans>
                                )}
                              </p>
                            )}
                            <p className="text-sm text-muted-foreground">
                              <Trans>以下是编码预览，并非分章后的正文。</Trans>{" "}
                              {file.samplesOverlap && (
                                <Trans>预览片段在原文中有重叠。</Trans>
                              )}
                            </p>
                            <div className="grid gap-4 md:grid-cols-3">
                              {file.samples.map((text, sample) => (
                                <div
                                  // biome-ignore lint/suspicious/noArrayIndexKey: 固定的首中尾编码预览。
                                  key={`${file.id}-${sample}`}
                                  className="min-w-0"
                                >
                                  <p className="mb-1 text-xs font-medium text-muted-foreground">
                                    {[t`开头`, t`中间`, t`末尾`][sample]}
                                  </p>
                                  <pre className="max-h-36 overflow-auto border-l pl-3 font-sans text-xs leading-5 wrap-anywhere whitespace-pre-wrap">
                                    {text}
                                  </pre>
                                </div>
                              ))}
                            </div>
                          </div>
                        </ItemFooter>
                      </Item>
                    </Fragment>
                  );
                })}
              </div>
            )}
          </form>
          {dragging ? (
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
        </div>
      )}
    </PageShell>
  );
}

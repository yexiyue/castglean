import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { Disclosure } from "@/components/disclosure";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  type AnalysisSnapshot,
  commands,
  type Edit,
  type GroupEditPage,
  type GroupEditRow,
  type GroupSpeechMode,
  type Segment,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";

interface GroupSubmission {
  id: string;
  revision: number;
  edit: Extract<Edit, { type: "assign_group" }>;
  savedRevision?: number;
}

interface Props {
  snapshot: AnalysisSnapshot;
  segment: Segment;
  onSaved: (revision: number) => Promise<void>;
}

export function GroupAttributionDialog({ snapshot, segment, onSaved }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<Button size="sm" variant="outline" />}
        disabled={snapshot.stale}
      >
        <Trans comment="Open the editor to assign one or several lines to a group of speakers">
          归属到群体
        </Trans>
      </DialogTrigger>
      {open && (
        <GroupEditor
          snapshot={snapshot}
          segment={segment}
          onSaved={onSaved}
          onClose={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}

function GroupEditor({
  snapshot,
  segment,
  onSaved,
  onClose,
}: Props & { onClose: () => void }) {
  const { t } = useLingui();
  const fieldId = useId();
  const [base] = useState(snapshot);
  const initial =
    segment.attribution.state === "group" ? segment.attribution : null;
  const [target, setTarget] = useState(initial?.group.id ?? "new");
  const [mode, setMode] = useState<GroupSpeechMode>(
    initial?.mode ?? "anonymous",
  );
  const [name, setName] = useState("");
  const [page, setPage] = useState<number | null>(null);
  const [data, setData] = useState<GroupEditPage | null>(null);
  const [readError, setReadError] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [selected, setSelected] = useState<Map<string, GroupEditRow>>(
    new Map(),
  );
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const saving = useRef(false);
  const readVersion = base.versionId;
  const { projectId, chapterId } = base.binding;
  const [pending, setPending] = useWorkspaceState<GroupSubmission | null>(
    projectId,
    `group-attribution-submission:${chapterId}`,
    null,
  );
  const savedRevision = pending?.savedRevision ?? null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry counter refreshes the same frozen page.
  useEffect(() => {
    if (!readVersion) return;
    let active = true;
    setReadError(false);
    void commands
      .chapterAnalysisGroupPage(projectId, readVersion, segment.id, page)
      .then(
        (result) => {
          if (!active) return;
          setData(result);
        },
        () => {
          if (active) setReadError(true);
        },
      );
    return () => {
      active = false;
    };
  }, [projectId, readVersion, segment.id, page, readAttempt]);

  useEffect(() => {
    if (initialLoaded || !data) return;
    const row = data.rows.find((item) => item.id === segment.id);
    if (row) setSelected(new Map([[row.id, row]]));
    setInitialLoaded(true);
  }, [data, initialLoaded, segment.id]);

  const selectedRows = [...selected.values()].sort(
    (a, b) => a.range.start - b.range.start,
  );
  const protectedCount = selectedRows.filter((row) => row.protected).length;
  const stale = base.revision !== snapshot.revision || snapshot.stale;
  const canSubmit =
    !!selectedRows.length && !stale && (target !== "new" || !!name.trim());

  async function save() {
    if (saving.current || (!pending && !canSubmit)) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    const submission: GroupSubmission = pending ?? {
      id: crypto.randomUUID(),
      revision: base.revision,
      edit: {
        type: "assign_group",
        source: base.binding,
        ids: selectedRows.map((row) => row.id),
        mode,
        target:
          target === "new"
            ? { type: "new", name: name.trim(), anchor: segment.range }
            : { type: "existing", id: target },
      },
    };
    setPending(submission);
    let revision = submission.savedRevision;
    try {
      if (revision === undefined) {
        const result = await commands.chapterAnalysisEdit(
          projectId,
          chapterId,
          submission.id,
          submission.revision,
          submission.edit,
        );
        revision = result.revision;
        const saved = { ...submission, savedRevision: revision };
        setPending((current) =>
          current?.id === submission.id ? saved : current,
        );
      }
      await onSaved(revision);
      setPending((current) => (current?.id === submission.id ? null : current));
      onClose();
    } catch (cause) {
      if (
        revision === undefined &&
        (cause === "conflict" ||
          cause === "invalid_data" ||
          cause === "not_found" ||
          cause === "source_changed")
      ) {
        setPending((current) =>
          current?.id === submission.id ? null : current,
        );
      }
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <DialogContent scrollable="large" padding="none">
      <form
        className="flex min-h-0 flex-1 flex-col"
        aria-labelledby={`${fieldId}-title`}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DialogHeader>
          <DialogTitle id={`${fieldId}-title`}>
            <Trans>归属到群体</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>选择同一场景的台词。</Trans>
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
          <FieldSet
            disabled={busy || pending !== null}
            className="grid min-w-0 gap-2"
          >
            <FieldLegend variant="label" className="font-medium">
              <Trans>台词</Trans>
            </FieldLegend>
            {readError ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2"
              >
                <Trans>无法读取本章台词。</Trans>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setReadAttempt((value) => value + 1)}
                >
                  <Trans>重新读取</Trans>
                </Button>
              </div>
            ) : data ? (
              <>
                <ul className="max-h-56 divide-y overflow-y-auto border-y">
                  {data.rows.map((row) => (
                    <li key={row.id}>
                      <FieldLabel
                        className="min-h-11 w-full cursor-pointer items-start gap-2 py-2 font-normal"
                        htmlFor={`${fieldId}-dialogue-${row.id}`}
                      >
                        <Checkbox
                          id={`${fieldId}-dialogue-${row.id}`}
                          className="mt-0.5"
                          disabled={busy || pending !== null}
                          name="dialogue"
                          value={row.id}
                          checked={selected.has(row.id)}
                          onCheckedChange={(checked) => {
                            setSelected((previous) => {
                              const next = new Map(previous);
                              if (checked) next.set(row.id, row);
                              else next.delete(row.id);
                              return next;
                            });
                          }}
                        />
                        <span className="min-w-0 wrap-anywhere">
                          <span className="block text-xs text-muted-foreground">
                            {t`第 ${row.line + 1} 行`}
                            {row.protected && ` · ${t`人工修改`}`}
                          </span>
                          {row.text}
                        </span>
                      </FieldLabel>
                    </li>
                  ))}
                </ul>
                {data.totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={data.page === 0}
                      onClick={() => {
                        setData(null);
                        setPage(data.page - 1);
                      }}
                    >
                      <Trans>上一页</Trans>
                    </Button>
                    <span className="text-xs tabular-nums">
                      {data.page + 1} / {data.totalPages}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={data.page + 1 === data.totalPages}
                      onClick={() => {
                        setData(null);
                        setPage(data.page + 1);
                      }}
                    >
                      <Trans>下一页</Trans>
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <p role="status" className="text-muted-foreground">
                <Trans>正在读取台词…</Trans>
              </p>
            )}
          </FieldSet>

          <FieldGroup className="grid gap-2 sm:grid-cols-2">
            <Field className="gap-1">
              <FieldLabel htmlFor={`${fieldId}-group`}>
                <Trans comment="The scene-local group receiving the dialogue attribution">
                  群体
                </Trans>
              </FieldLabel>
              <NativeSelect
                id={`${fieldId}-group`}
                name="group"
                value={target}
                disabled={busy || pending !== null}
                onChange={(event) => setTarget(event.currentTarget.value)}
              >
                <option value="new">{t`新建群体`}</option>
                {(data?.groups ?? []).map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name} · {t`第 ${group.line + 1} 行`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field className="gap-1">
              <FieldLabel htmlFor={`${fieldId}-mode`}>
                <Trans comment="Whether a crowd speaks in unison or an unnamed member speaks">
                  发言方式
                </Trans>
              </FieldLabel>
              <NativeSelect
                id={`${fieldId}-mode`}
                name="mode"
                value={mode}
                disabled={busy || pending !== null}
                onChange={(event) =>
                  setMode(event.currentTarget.value as GroupSpeechMode)
                }
              >
                <option value="anonymous">{t`匿名发言`}</option>
                <option value="chorus">{t`齐声`}</option>
              </NativeSelect>
            </Field>
            {target === "new" && (
              <Field className="gap-1 sm:col-span-2">
                <FieldLabel htmlFor={`${fieldId}-name`}>
                  <Trans>群体名称</Trans>
                </FieldLabel>
                <Input
                  id={`${fieldId}-name`}
                  name="groupName"
                  required
                  value={name}
                  maxLength={120}
                  disabled={busy || pending !== null}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </Field>
            )}
          </FieldGroup>

          <Disclosure
            className="text-muted-foreground"
            title={
              <Plural
                value={selectedRows.length}
                one="已选 # 条台词"
                other="已选 # 条台词"
              />
            }
          >
            <ol className="mt-1 max-h-24 list-decimal overflow-y-auto ps-6">
              {selectedRows.map((row) => (
                <li key={row.id} className="wrap-anywhere">
                  {row.text}
                </li>
              ))}
            </ol>
          </Disclosure>
          {protectedCount > 0 && (
            <p className="text-muted-foreground">
              <Plural
                value={protectedCount}
                one="将替换 # 条人工确认的归属。"
                other="将替换 # 条人工确认的归属。"
              />
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {savedRevision === null
                ? t`群体归属保存失败，已保留选择。`
                : t`修改已保存，结果读取失败。`}
            </p>
          )}
          {stale && !pending && (
            <p role="alert" className="text-destructive">
              <Trans>章节归属已更新，请重新打开后再提交。</Trans>
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            <Trans>取消</Trans>
          </Button>
          <Button type="submit" disabled={busy || (!pending && !canSubmit)}>
            {savedRevision !== null ? t`重新读取结果` : t`保存群体归属`}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

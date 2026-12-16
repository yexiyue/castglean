import type { Interrupt } from "@ag-ui/core";
import {
  useAgUiInterrupts,
  useAgUiSubmitInterruptResponses,
} from "@assistant-ui/react-ag-ui";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApprovalActions } from "@/components/assistant-ui/elements/approval-actions";
import {
  AudioLinesIcon,
  ChevronDownIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { FieldSet } from "@/components/ui/field";
import { useWorkspaceState } from "@/lib/desktop-session";
import { CastingChoices, CastingTextEditor } from "./casting-choices";
import {
  invalidWords,
  metadataSchema,
  useCastingResources,
} from "./casting-resources";

type Decision =
  | { decision: "approve"; items: { id: string; text: string }[] }
  | { decision: "reject"; feedback: string };

type Editor =
  | { kind: "text"; id: string; value: string }
  | { kind: "feedback"; value: string };
type Draft = {
  selected: Record<string, boolean>;
  texts: Record<string, string>;
  editor: Editor | null;
};

export function CastingApproval({
  id,
  projectId,
  interrupt,
  blocked,
  recovery,
  accept,
}: {
  id: string;
  projectId: string;
  interrupt: Interrupt;
  blocked: boolean;
  recovery: ReactNode;
  accept: (submit: () => Promise<void>) => Promise<void>;
}) {
  const { t } = useLingui();
  const submit = useAgUiSubmitInterruptResponses();
  const ready = useAgUiInterrupts().some((value) => value.id === interrupt.id);
  const [draft, setDraft] = useWorkspaceState<Draft>(
    projectId,
    `castingApproval:${interrupt.id}`,
    { selected: {}, texts: {}, editor: null },
  );

  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const editor = draft.editor;
  const previousEditor = useRef(editor);
  useLayoutEffect(() => {
    const prev = previousEditor.current;
    previousEditor.current = editor;
    if (!open || prev?.kind === editor?.kind) return;
    const focus = editor
      ? panel.current?.querySelector("textarea")
      : prev?.kind === "text"
        ? Array.from(
            panel.current?.querySelectorAll<HTMLButtonElement>(
              "[data-edit-choice]",
            ) ?? [],
          ).find((button) => button.dataset.editChoice === prev.id)
        : panel.current?.querySelector<HTMLButtonElement>("[data-return-plan]");
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: "nearest" });
  }, [editor, open]);

  const parsed = useMemo(
    () => metadataSchema.safeParse(interrupt.metadata),
    [interrupt.metadata],
  );
  const {
    choices,
    loading: refreshing,
    error: resourceError,
    refresh,
  } = useCastingResources(parsed.data?.castingAuditionPlan.items ?? [], draft);
  if (!parsed.success) {
    return (
      <p role="status" className="text-muted-foreground">
        <Trans>无法读取试听计划。</Trans>
      </p>
    );
  }
  const { items } = parsed.data.castingAuditionPlan;
  const retry = parsed.data.retry;
  const busy = blocked || !ready || sending;
  const availableCount = choices.filter((item) => item.available).length;
  const selected = choices
    .filter((item) => item.checked)
    .map(({ id, words }) => ({ id, text: words.trim() }));
  const count = selected.length;
  const all = count === availableCount;
  const editing =
    editor?.kind === "text"
      ? choices.find((item) => item.id === editor.id)
      : undefined;
  const invalidSelection = choices.some((item) => item.checked && item.invalid);
  const value = editor?.value.trim() ?? "";
  const invalid =
    editor?.kind === "feedback"
      ? value.includes("\0") || new TextEncoder().encode(value).length > 4096
      : !editing || invalidWords(value, editing.limit);
  function changeEditor(next: Editor | null) {
    setFailed(false);
    setDraft((prev) => ({ ...prev, editor: next }));
  }

  async function send(payload: Decision) {
    if (busy) return;
    setSending(true);
    setFailed(false);
    try {
      await accept(() =>
        submit([{ interruptId: interrupt.id, status: "resolved", payload }]),
      );
      // Acceptance precedes the next session frame. Keep this interrupt locked
      // until its keyed panel is replaced, even after AG-UI clears the answer.
    } catch {
      setFailed(true);
      setSending(false);
    }
  }

  const title = retry ? t`重试未完成的试听` : t`试听方案`;
  const connecting = !ready && !sending && !recovery;
  return (
    <div
      ref={panel}
      id={id}
      data-slot="casting-approval"
      className="mb-1 min-w-0 rounded-xl border bg-background text-sm"
    >
      <FieldSet
        className="block min-w-0"
        aria-label={title}
        aria-busy={sending || refreshing || connecting}
      >
        <div className="flex max-h-[min(56dvh,25rem)] min-w-0 flex-col">
          <div className="flex shrink-0 items-center gap-1 px-2 py-1.5">
            <Button
              variant="ghost"
              size="sm"
              data-casting-approval-trigger=""
              className="group min-w-0 flex-1 justify-start gap-2 px-1.5 font-semibold aria-expanded:bg-transparent"
              aria-expanded={open}
              aria-controls={`${id}-body`}
              onClick={() => setOpen(!open)}
            >
              {connecting ? (
                <LoaderCircleIcon
                  aria-hidden
                  className="motion-safe:animate-spin"
                />
              ) : (
                <AudioLinesIcon aria-hidden />
              )}
              <span className="min-w-0 truncate">{title}</span>
              {!open && (
                <span className="font-normal text-muted-foreground tabular-nums">
                  {count}/{items.length}
                </span>
              )}
              <ChevronDownIcon
                aria-hidden
                className="ms-auto text-muted-foreground group-aria-expanded:rotate-180"
              />
            </Button>
            {open &&
              !editor &&
              (resourceError || availableCount < items.length) && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  disabled={busy || refreshing}
                  onClick={() => void refresh()}
                  aria-label={t`重新检查模型`}
                  title={t`重新检查模型`}
                >
                  <RefreshCwIcon
                    aria-hidden
                    className={refreshing ? "motion-safe:animate-spin" : ""}
                  />
                </Button>
              )}
            {open && !editor && availableCount > 1 && (
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                disabled={busy}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    selected: Object.fromEntries(
                      choices.map((item) => [item.id, item.available && !all]),
                    ),
                  }))
                }
              >
                {all ? <Trans>取消全选</Trans> : <Trans>全选</Trans>}
              </Button>
            )}
          </div>
          <div
            id={`${id}-body`}
            hidden={!open}
            className={open ? "flex min-h-0 flex-col" : "hidden"}
          >
            <div
              data-slot="casting-choice-body"
              className="min-h-0 overflow-y-auto overscroll-contain px-3"
            >
              {editor ? (
                <CastingTextEditor
                  choice={editing}
                  value={editor.value}
                  invalid={invalid}
                  disabled={busy}
                  onChange={(value) => changeEditor({ ...editor, value })}
                />
              ) : (
                <CastingChoices
                  items={choices}
                  disabled={busy}
                  checking={refreshing || resourceError}
                  onSelect={(key, checked) =>
                    setDraft((prev) => ({
                      ...prev,
                      selected: { ...prev.selected, [key]: checked },
                    }))
                  }
                  onEdit={(item) =>
                    changeEditor({
                      kind: "text",
                      id: item.id,
                      value: item.words,
                    })
                  }
                />
              )}
            </div>
            {!recovery && (failed || resourceError) && (
              <p role="alert" className="px-3 pb-2 text-xs text-destructive">
                {resourceError ? (
                  <Trans>无法检查模型，请重试。</Trans>
                ) : (
                  <Trans>提交未完成。请检查文字和模型状态后重试。</Trans>
                )}
              </p>
            )}
            {!recovery && !sending && ready && (blocked || refreshing) && (
              <p
                role="status"
                className="px-3 pb-2 text-xs text-muted-foreground"
              >
                {blocked ? (
                  <Trans>请先确认助手模型和会话状态。</Trans>
                ) : (
                  <Trans>正在读取模型目录…</Trans>
                )}
              </p>
            )}
            {!recovery && (
              <ApprovalActions className="shrink-0 justify-between gap-1.5 border-t p-2">
                {editor ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={sending}
                      onClick={() => changeEditor(null)}
                    >
                      <Trans>取消</Trans>
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || invalid}
                      onClick={() => {
                        if (editor.kind === "feedback")
                          void send({ decision: "reject", feedback: value });
                        else
                          setDraft((prev) => ({
                            ...prev,
                            texts: { ...prev.texts, [editor.id]: value },
                            editor: null,
                          }));
                      }}
                    >
                      {editing ? (
                        <Trans>保存文本</Trans>
                      ) : (
                        <Trans>确认退回</Trans>
                      )}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      data-return-plan=""
                      size="sm"
                      variant="ghost"
                      className="text-muted-foreground"
                      disabled={busy}
                      onClick={() =>
                        retry
                          ? void send({ decision: "reject", feedback: "" })
                          : changeEditor({ kind: "feedback", value: "" })
                      }
                    >
                      {retry ? (
                        <Trans>跳过并发布建议</Trans>
                      ) : (
                        <Trans>退回方案</Trans>
                      )}
                    </Button>
                    <Button
                      size="sm"
                      data-answer-focus=""
                      disabled={
                        busy ||
                        refreshing ||
                        resourceError ||
                        invalidSelection ||
                        count === 0
                      }
                      onClick={() =>
                        void send({ decision: "approve", items: selected })
                      }
                    >
                      {sending && (
                        <LoaderCircleIcon
                          aria-hidden
                          className="motion-safe:animate-spin"
                        />
                      )}
                      {retry
                        ? t`重试 ${count} 条`
                        : count
                          ? t`生成 ${count} 条试听`
                          : t`生成试听`}
                    </Button>
                  </>
                )}
              </ApprovalActions>
            )}
          </div>
          {recovery && (
            <div className="max-h-[36dvh] shrink-0 overflow-y-auto border-t px-3 py-1">
              {recovery}
            </div>
          )}
        </div>
      </FieldSet>
    </div>
  );
}

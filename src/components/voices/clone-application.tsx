import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { useBindingOperations } from "@/hooks/use-binding-operations";
import { useModelResources } from "@/hooks/use-model-resources";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  type BindingStateView_Serialize,
  type Character,
  commands,
  type LibraryVoice,
  type LocalProjectSnapshot_Serialize,
  type ReferenceSet,
} from "@/lib/bindings";
import {
  type CloneChoice,
  type CloneOrigin,
  type CloneReview,
  stageCloneReview,
} from "@/lib/clone-application";
import { useDesktopSession } from "@/lib/desktop-session";
import { reportFrontendFault } from "@/lib/frontend-log";
import { useLocalProjects } from "@/lib/local-projects";
import { modelId } from "@/lib/models";
import { supportsReference } from "@/lib/reference-duration";
import { sameTarget } from "@/lib/voice-audition";
import {
  defaultReference,
  matchesReferenceBinding,
  ReferenceBindingOptions,
  referenceBindingEdit,
} from "./reference-binding-options";

export function SavedCloneActions({
  id,
  voiceId,
  studio,
}: {
  id: string;
  voiceId: string;
  studio: VoiceStudio;
}) {
  const { t } = useLingui();
  const { projects, setImportRequest } = useLocalProjects();
  const { workspace } = useDesktopSession();
  const navigate = useNavigate();
  const { entry } = useSearch({ from: "/voices/new" });
  const origin =
    entry === "project"
      ? (workspace("voices")["clone-origin"] as CloneOrigin | undefined)
      : undefined;
  const books = projects.filter(
    (book) => book.sourceCount > 0 && book.id !== "sample",
  );
  const [book, setBook] = useState(origin?.projectId ?? "");
  function choice(): CloneChoice {
    const preferred = workspace("voices")[`clone-preference:${id}`];
    const result = studio.jobs.find(
      (job) => job.id === preferred && job.audio && job.state === "Succeeded",
    )?.request;
    const model =
      result?.kind === "audition" &&
      result.voice.kind === "candidate" &&
      result.voice.id === id
        ? modelId(result)
        : undefined;
    return { voiceId, model };
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {books.length > 0 && (
        <>
          <NativeSelect
            className="max-w-full"
            value={book}
            aria-label={t`选择应用到的书籍`}
            onChange={(e) => setBook(e.target.value)}
          >
            <option value="">{t`选择书籍`}</option>
            {books.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </NativeSelect>
          <Button
            size="sm"
            variant="outline"
            disabled={!books.some((item) => item.id === book)}
            onClick={() => {
              const ticket = stageCloneReview(
                workspace(book),
                book,
                choice(),
                origin,
              );
              void navigate({
                to: "/project/$id",
                params: { id: book },
                search: { section: "characters" },
                state: { cloneReview: ticket },
              });
            }}
          >
            <Trans>去书中确认</Trans>
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        onClick={(e) =>
          setImportRequest(
            { kind: "open", mode: "book", clone: choice() },
            e.currentTarget,
          )
        }
      >
        {books.length === 0 ? t`导入第一本书` : t`导入新书`}
      </Button>
    </div>
  );
}

type ReviewData = {
  project: LocalProjectSnapshot_Serialize;
  voice: LibraryVoice;
  references: ReferenceSet;
  characters: Character[];
  bindings: BindingStateView_Serialize[];
};

export function PendingCloneReview({ projectId }: { projectId: string }) {
  const { workspace } = useDesktopSession();
  const ticket = useRouterState({
    select: (state) => state.location.state.cloneReview,
  });
  const [closed, setClosed] = useState<string>();
  const session = workspace(projectId);
  const pending = session.pendingClone as CloneReview | undefined;
  if (
    !pending ||
    !ticket ||
    pending.ticket !== ticket ||
    pending.projectId !== projectId ||
    closed === ticket
  )
    return null;
  return (
    <ReviewDialog
      key={ticket}
      intent={pending}
      close={() => {
        if (session.pendingClone === pending) delete session.pendingClone;
        setClosed(ticket);
      }}
    />
  );
}

function ReviewDialog({
  intent,
  close,
}: {
  intent: CloneReview;
  close: () => void;
}) {
  const { t } = useLingui();
  const { projectId, voiceId } = intent;
  const operations = useBindingOperations(projectId);
  const resources = useModelResources("speech");
  const [data, setData] = useState<ReviewData | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [target, setTarget] = useState(intent.target);
  const [model, setModel] = useState(intent.model ?? "");
  const [emotions, setEmotions] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [success, setSuccess] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const selectId = useId();
  useEffect(() => {
    let active = true;
    setData(null);
    setFailed(false);
    void Promise.all([
      commands.localProjectSnapshot(projectId),
      commands.listLibraryVoices(),
      commands.chapterAnalysisCharacters(projectId),
      commands.voiceBindingBindings(projectId),
      commands.referenceSet(voiceId),
    ])
      .then(([project, inventory, characters, bindings, references]) => {
        if (!active) return;
        const voice = inventory.voices.find(
          (row) => row.id === voiceId && row.origin.kind === "imported",
        );
        if (project.id !== projectId || !voice) {
          if (project.id !== projectId)
            reportFrontendFault(
              "clone_error",
              new Error("clone_project_mismatch"),
            );
          setFailed(true);
          return;
        }
        setData({
          project,
          voice,
          references,
          characters: characters.filter(
            (row) => row.status === "confirmed" && row.projectId === projectId,
          ),
          bindings,
        });
        setConflict(
          retry === 0 &&
            intent.projectRevision != null &&
            intent.projectRevision !== project.revision,
        );
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [projectId, voiceId, retry, intent.projectRevision]);
  const existing = data?.bindings.find((row) => sameTarget(row.target, target));
  const versions = data?.references.revision ? data.references : undefined;
  const reference = versions ? defaultReference(versions) : undefined;
  const duration = versions ? reference?.duration : data?.voice.duration;
  const missing =
    target.kind === "character" &&
    !data?.characters.some((c) => c.id === target.character_id);
  const options =
    data && !resources.error && !resources.loading
      ? resources.entries.filter(
          (row) =>
            row.resource === "Ready" &&
            row.capabilities.reference_cloning &&
            row.available_devices.length > 0 &&
            supportsReference(row, duration),
        )
      : [];
  const selected = options.find((item) => modelId(item) === model);
  const blockedModel =
    !!model && (!selected || (!!versions && !reference?.available));
  const disabled =
    saving ||
    !!operations.operation ||
    !!operations.profileOperation ||
    !!operations.identityOperation;
  async function confirm() {
    if (!data || disabled || conflict || missing || blockedModel) return;
    setSaving(true);
    try {
      const voice = { kind: "library", id: voiceId } as const;
      const accepted = await operations.start(
        target,
        selected
          ? referenceBindingEdit(voiceId, selected, data.references, emotions)
          : { type: "bind", voice },
        {
          projectRevision: data.project.revision,
          bindingRevision: existing?.revision ?? 0,
        },
      );
      if (!accepted) return;
      setSubmitted(true);
      if (!operations.operation) finish();
    } finally {
      setSaving(false);
    }
  }
  function finish() {
    const actual = operations.latest?.bindings.find((row) =>
      sameTarget(row.target, target),
    );
    if (
      actual?.voice?.kind !== "library" ||
      actual.voice.id !== voiceId ||
      (model
        ? !data ||
          !actual.cloneRoute ||
          modelId(actual.cloneRoute) !== model ||
          !matchesReferenceBinding(actual.cloneRoute, data.references, emotions)
        : !!actual.cloneRoute)
    ) {
      setConflict(true);
      return;
    }
    setSuccess(true);
  }
  const refresh = async () => {
    setSaving(true);
    try {
      if (submitted && operations.operation) await operations.abandon();
      if (!operations.operation) {
        setSubmitted(false);
        setEmotions(false);
        setRetry((n) => n + 1);
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent scrollable="standard">
        <DialogHeader>
          <DialogTitle>
            <Trans>确认应用音色</Trans>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="grid gap-4 text-sm">
            {failed ? (
              <p role="alert">
                <Trans>无法读取书籍或音色，未修改绑定。</Trans>
              </p>
            ) : !data ? (
              <p role="status">
                <Trans>读取中…</Trans>
              </p>
            ) : (
              <>
                <p className="wrap-anywhere">
                  <strong>{data.voice.name}</strong> → {data.project.title}
                </p>
                {success ? (
                  <p role="status">
                    <Trans>已应用到所选目标，已有录音保持不变。</Trans>
                  </p>
                ) : (
                  <>
                    <FieldLabel htmlFor={selectId}>
                      <Trans>应用目标</Trans>
                    </FieldLabel>
                    <NativeSelect
                      id={selectId}
                      disabled={disabled}
                      value={
                        target.kind === "narrator"
                          ? "n"
                          : `c:${target.character_id}`
                      }
                      onChange={(e) => {
                        const value = e.target.value;
                        setEmotions(false);
                        setTarget(
                          value === "n"
                            ? { kind: "narrator" }
                            : {
                                kind: "character",
                                character_id: value.slice(2),
                              },
                        );
                      }}
                    >
                      {missing && target.kind === "character" && (
                        <option
                          disabled
                          value={`c:${target.character_id}`}
                        >{t`原角色已不可用，请重新选择`}</option>
                      )}
                      <option value="n">{t`旁白`}</option>
                      {data.characters.map((c) => (
                        <option key={c.id} value={`c:${c.id}`}>
                          {c.displayName}
                        </option>
                      ))}
                    </NativeSelect>
                    <FieldLabel htmlFor={`${selectId}-model`}>
                      <Trans>克隆模型</Trans>
                    </FieldLabel>
                    <NativeSelect
                      id={`${selectId}-model`}
                      disabled={disabled}
                      value={model}
                      onChange={(e) => {
                        setEmotions(false);
                        setModel(e.target.value);
                      }}
                    >
                      <option value="">{t`仅选音色，生成前再确认模型`}</option>
                      {model && !selected && (
                        <option
                          value={model}
                          disabled
                        >{t`偏好模型不可用，请重新选择`}</option>
                      )}
                      {options.map((row) => (
                        <option key={modelId(row)} value={modelId(row)}>
                          {row.name}
                        </option>
                      ))}
                    </NativeSelect>
                    {versions && (
                      <ReferenceBindingOptions
                        voiceId={voiceId}
                        set={versions}
                        current={
                          existing?.voice?.kind === "library" &&
                          existing.voice.id === voiceId
                            ? existing.cloneRoute
                            : undefined
                        }
                        model={selected}
                        disabled={disabled || conflict}
                        emotions={emotions}
                        onEmotionsChange={setEmotions}
                      />
                    )}
                    {existing?.cloneRoute && !model && (
                      <p className="text-xs text-muted-foreground">
                        <Trans>仅选音色会清除原有的模型和版本设置。</Trans>
                      </p>
                    )}
                    {existing?.voice && (
                      <p>
                        <Trans>
                          确认后将替换此目标当前使用的音色，不更改已有录音。
                        </Trans>
                      </p>
                    )}
                    {conflict && (
                      <p role="alert">
                        <Trans>
                          书籍或音色设置已更新，请重新读取并核对目标。
                        </Trans>
                      </p>
                    )}
                    {operations.operation && (
                      <p role="alert">
                        <Trans>音色已保存在音色库，绑定结果尚未确认。</Trans>
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>
            {success ? t`完成` : t`暂不应用`}
          </Button>
          {!success &&
            (failed || conflict || (submitted && operations.operation) ? (
              <>
                <Button
                  variant="outline"
                  disabled={saving}
                  onClick={() => void refresh()}
                >
                  <Trans>重新读取</Trans>
                </Button>
                {submitted &&
                  operations.operation &&
                  operations.operation.error !== "rejected" && (
                    <Button
                      disabled={saving}
                      onClick={async () => {
                        setSaving(true);
                        try {
                          await operations.resume();
                          if (!operations.operation) finish();
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      <Trans>核对并重试</Trans>
                    </Button>
                  )}
              </>
            ) : (
              <Button
                disabled={!data || disabled || missing || blockedModel}
                onClick={() => void confirm()}
              >
                <Trans>确认应用</Trans>
              </Button>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

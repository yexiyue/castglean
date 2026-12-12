import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  type ByteRange,
  type Character,
  commands,
  type Edit,
  type ManualSpeaker,
  type SourceBinding,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import type { SelectionAttributionSuggestion } from "@/lib/projects/selection-attribution";

export type ManualAttributionRequest = {
  source: SourceBinding;
  revision: number;
} & (
  | {
      kind: "assign";
      range: ByteRange;
      text: string;
      replacesAttribution: boolean;
      suggestion?: SelectionAttributionSuggestion;
    }
  | { kind: "fill" }
  | { kind: "undo" }
);

type ManualAttributionDialogProps = {
  request: ManualAttributionRequest;
  characters: Character[];
  onClose: () => void;
  onSaved: (revision: number) => Promise<void>;
  returnFocus: () => HTMLElement | null;
};

type SaveFailure = "write" | "read" | "conflict";
type SaveOperation = {
  commandId: string;
  edit: Edit;
  savedRevision: number | null;
};

export function ManualAttributionDialog({
  request,
  characters,
  onClose,
  onSaved,
  returnFocus,
}: ManualAttributionDialogProps) {
  const { t } = useLingui();
  const searchId = useId();
  const nameId = useId();
  const kindId = useId();
  const roleId = useId();
  const suggestion = request.kind === "assign" ? request.suggestion : undefined;
  const suggestedKind = suggestion?.kind;
  const suggestedSpeaker = suggestion?.speaker;
  const [kind, setKind] = useState<"speech" | "thought" | "narration">(
    suggestedKind === "thought" || suggestedKind === "narration"
      ? suggestedKind
      : "speech",
  );
  const [role, setRole] = useState(() => {
    if (suggestedSpeaker?.type === "new") return "new";
    if (
      suggestedSpeaker?.type === "existing" &&
      characters.some(
        (character) => character.id === suggestedSpeaker.character_id,
      )
    ) {
      return suggestedSpeaker.character_id;
    }
    return "";
  });
  const [search, setSearch] = useState("");
  const [name, setName] = useState(
    suggestedSpeaker?.type === "new" ? suggestedSpeaker.name : "",
  );
  const [operation, setOperation] = useWorkspaceState<SaveOperation | null>(
    request.source.projectId,
    `manual-attribution-operation:${request.source.chapterId}`,
    null,
  );
  const [failure, setFailure] = useState<SaveFailure | null>(() => {
    if (!operation) return null;
    return operation.savedRevision === null ? "write" : "read";
  });
  const [busy, setBusy] = useState(false);
  const canClose = !busy && failure !== "write" && failure !== "read";
  const saveActive = useRef(false);
  const displayName = name.trim();
  const searchTerm = search.trim().toLocaleLowerCase();
  const matchingCharacters = characters.filter(
    (character) =>
      character.id === role ||
      character.displayName.toLocaleLowerCase().includes(searchTerm),
  );
  const duplicate =
    displayName.length > 0 &&
    characters.some((character) => character.displayName === displayName);
  const canSave =
    !!operation ||
    request.kind !== "assign" ||
    kind === "narration" ||
    (role === "new" ? displayName.length > 0 : role !== "");

  function createEdit(): Edit {
    switch (request.kind) {
      case "undo":
        return { type: "undo" };
      case "fill":
        return { type: "fill_narrator", source: request.source };
      case "assign": {
        let speaker: ManualSpeaker;
        if (kind === "narration") speaker = { type: "narrator" };
        else if (role === "new") speaker = { type: "new", name: displayName };
        else speaker = { type: "existing", character_id: role };

        return {
          type: "assign_range",
          source: request.source,
          range: request.range,
          kind,
          speaker,
        };
      }
    }
  }

  async function save(): Promise<void> {
    if (saveActive.current || !canSave || failure === "conflict") return;
    saveActive.current = true;
    setBusy(true);
    setFailure(null);
    const { source } = request;
    const pending = operation ?? {
      commandId: crypto.randomUUID(),
      edit: createEdit(),
      savedRevision: null,
    };
    let savedRevision = pending.savedRevision;
    setOperation(pending);
    try {
      if (savedRevision === null) {
        const receipt = await commands.chapterAnalysisEdit(
          source.projectId,
          source.chapterId,
          pending.commandId,
          request.revision,
          pending.edit,
        );
        savedRevision = receipt.revision;
        setOperation({ ...pending, savedRevision });
      }
      await onSaved(savedRevision);
      setOperation(null);
      onClose();
    } catch (error) {
      if (savedRevision !== null) {
        setFailure("read");
      } else if (
        error === "conflict" ||
        error === "source_changed" ||
        error === "invalid_data"
      ) {
        setOperation(null);
        setFailure("conflict");
      } else {
        setFailure("write");
      }
    } finally {
      saveActive.current = false;
      setBusy(false);
    }
  }
  const titles = {
    assign: t`归属给角色`,
    fill: t`将未标注段设为旁白`,
    undo: t`撤回本章上次归属修改`,
  };
  const failureMessages = {
    read: t`归属已保存，读取结果失败。`,
    conflict: t`无法保存到当前版本，请关闭后重新选择原文。`,
    write: t`尚未确认归属是否保存。重试会沿用原操作。`,
  };
  let saveLabel = request.kind === "undo" ? t`确认撤回` : t`保存归属`;
  if (failure === "read") saveLabel = t`重试读取`;
  if (failure === "write") saveLabel = t`重试原操作`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && canClose) onClose();
      }}
    >
      <DialogContent
        scrollable={request.kind === "assign" ? "standard" : undefined}
        padding="none"
        className={request.kind === "assign" ? undefined : "sm:max-w-md"}
        finalFocus={() => returnFocus() ?? false}
        showCloseButton={canClose}
      >
        <DialogHeader>
          <DialogTitle>{titles[request.kind]}</DialogTitle>
          <DialogDescription>
            {request.kind === "undo" ? (
              <Trans>恢复本章上次归属修改前的版本。</Trans>
            ) : request.kind === "fill" ? (
              <Trans>只会处理本章尚未标注的原文，已有归属会保留。</Trans>
            ) : (
              <span className="line-clamp-4 whitespace-pre-wrap">
                {request.text}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        {(request.kind === "assign" || failure) && (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
            {request.kind === "assign" && (
              <>
                {suggestion && (
                  <div className="space-y-1 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs">
                    <p className="font-medium text-foreground">
                      <Trans>AI 建议归属</Trans>
                    </p>
                    <p className="wrap-break-word text-muted-foreground">
                      {suggestion.reason}
                    </p>
                    {!suggestion.speaker && (
                      <p className="text-muted-foreground">
                        <Trans>请手动确认片段类型或说话人。</Trans>
                      </p>
                    )}
                  </div>
                )}
                {request.replacesAttribution && (
                  <p className="text-xs text-muted-foreground">
                    <Trans>保存后，选区内的已有归属会更新。</Trans>
                  </p>
                )}
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={kindId}>
                      <Trans comment="Narration, dialogue or inner monologue for a manuscript selection">
                        片段类型
                      </Trans>
                    </FieldLabel>
                    <NativeSelect
                      id={kindId}
                      value={kind}
                      disabled={busy || !!failure}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (
                          value === "speech" ||
                          value === "thought" ||
                          value === "narration"
                        )
                          setKind(value);
                      }}
                    >
                      <option value="speech">{t`台词`}</option>
                      <option value="thought">{t`内心独白`}</option>
                      <option value="narration">{t`旁白`}</option>
                    </NativeSelect>
                  </Field>
                  {kind !== "narration" && characters.length > 0 && (
                    <Field>
                      <FieldLabel htmlFor={searchId}>
                        <Trans>搜索角色</Trans>
                      </FieldLabel>
                      <Input
                        id={searchId}
                        value={search}
                        disabled={busy || !!failure}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </Field>
                  )}
                  {kind !== "narration" && (
                    <Field>
                      <FieldLabel htmlFor={roleId}>
                        <Trans>说话人</Trans>
                      </FieldLabel>
                      <NativeSelect
                        id={roleId}
                        value={role}
                        disabled={busy || !!failure}
                        onChange={(event) => setRole(event.target.value)}
                      >
                        <option value="" disabled>{t`选择角色`}</option>
                        {matchingCharacters.map((character) => (
                          <option value={character.id} key={character.id}>
                            {character.displayName}
                          </option>
                        ))}
                        <option value="new">{t`新建角色`}</option>
                      </NativeSelect>
                    </Field>
                  )}
                  {role === "new" && kind !== "narration" && (
                    <Field>
                      <FieldLabel htmlFor={nameId}>
                        <Trans>角色名称</Trans>
                      </FieldLabel>
                      <Input
                        id={nameId}
                        value={name}
                        disabled={busy || !!failure}
                        onChange={(event) => setName(event.target.value)}
                        maxLength={120}
                      />
                      {duplicate && (
                        <FieldDescription>
                          <Trans>
                            已有同名角色。保存会创建独立角色，也可以在列表中选择已有角色。
                          </Trans>
                        </FieldDescription>
                      )}
                    </Field>
                  )}
                </FieldGroup>
              </>
            )}
            {failure && (
              <p role="alert" className="text-sm text-destructive">
                {failureMessages[failure]}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={!canClose} onClick={onClose}>
            <Trans>取消</Trans>
          </Button>
          <Button
            disabled={busy || !canSave || failure === "conflict"}
            onClick={() => void save()}
          >
            {saveLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

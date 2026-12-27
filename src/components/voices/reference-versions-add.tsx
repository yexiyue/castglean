import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import { useVoiceLibrary } from "@/hooks/use-voice-library";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { CandidateView } from "@/lib/bindings";
import {
  labelTooLong,
  useReferenceSet,
  versionName,
} from "./reference-versions-state";

type AddProps = {
  candidate: CandidateView;
  onAdded: () => void;
  studio: VoiceStudio;
  disabled: boolean;
};

export function AddReferenceVersion(props: AddProps) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            data-testid="reference-add"
            disabled={props.disabled}
          />
        }
      >
        <Trans>添加到已有音色</Trans>
      </DialogTrigger>
      <DialogContent scrollable="standard" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            <Trans>添加参考版本</Trans>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <AddTarget
            candidate={props.candidate}
            studio={props.studio}
            onAdded={props.onAdded}
            disabled={props.disabled}
            saving={saving}
            onSaving={setSaving}
            close={() => setOpen(false)}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

type TargetProps = AddProps & {
  saving: boolean;
  onSaving: (value: boolean) => void;
  close: () => void;
};

function AddTarget(props: TargetProps) {
  const { t } = useLingui();
  const library = useVoiceLibrary("");
  const [target, setTarget] = useState("");
  const voices = library.voices.filter(
    (voice) => voice.origin.kind === "imported",
  );
  const voice = voices.find((item) => item.id === target);
  const inputId = useId();
  if (library.loading)
    return (
      <p role="status">
        <Trans>正在读取音色库…</Trans>
      </p>
    );
  if (library.error)
    return (
      <div role="alert" className="space-y-2">
        <p>
          <Trans>无法读取音色库</Trans>
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void library.refresh()}
        >
          <Trans>重试</Trans>
        </Button>
      </div>
    );
  if (!voices.length)
    return (
      <p>
        <Trans>还没有可添加参考的个人克隆音色。请先将候选保存到音色库。</Trans>
      </p>
    );
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-1.5">
        <FieldLabel htmlFor={inputId}>
          <Trans>已有音色</Trans>
        </FieldLabel>
        <NativeSelect
          id={inputId}
          className="w-full min-w-0"
          data-testid="reference-target"
          value={target}
          disabled={props.saving}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="">{t`选择个人克隆音色`}</option>
          {voices.map((item, i) => (
            <option key={item.id} value={item.id}>
              {voices.some((v) => v.id !== item.id && v.name === item.name)
                ? `${item.name} (${i + 1})`
                : item.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      {voice && (
        <AddForm
          key={voice.id}
          candidate={props.candidate}
          studio={props.studio}
          onAdded={props.onAdded}
          disabled={props.disabled}
          onSaving={props.onSaving}
          close={props.close}
          saving={props.saving}
          id={voice.id}
          name={voice.name}
        />
      )}
    </div>
  );
}

function AddForm({
  id,
  name,
  candidate,
  disabled,
  studio,
  onSaving,
  onAdded,
  close,
}: TargetProps & { id: string; name: string }) {
  const { t } = useLingui();
  const { data, edit, feedback, saving, loading, conflict } =
    useReferenceSet(id);
  const [label, setLabel] = useState(candidate.voice.name);
  const [parent, setParent] = useState<string | null>(null);
  const [rights, setRights] = useState(false);
  const prefix = useId();
  const selected = parent
    ? data?.versions.findIndex((v) => v.id === parent)
    : -1;
  const missingParent = !!parent && selected === -1;
  const blocked =
    !rights ||
    !label.trim() ||
    labelTooLong(label) ||
    saving ||
    disabled ||
    loading ||
    conflict ||
    missingParent;
  async function add() {
    if (blocked) return;
    onSaving(true);
    try {
      const result = await edit({
        type: "add",
        candidate: candidate.id,
        label: label.trim(),
        parent,
      });
      if (!result) return;
      toast.add({
        type: "success",
        title: t`已为「${name}」添加参考版本，默认版本和情绪映射保持不变。`,
      });
      onAdded();
      close();
      studio.retryLoad();
    } finally {
      onSaving(false);
    }
  }
  return (
    <>
      {data && !loading && (
        <>
          <div className="grid min-w-0 gap-1.5">
            <FieldLabel htmlFor={`${prefix}-parent`}>
              <Trans>添加方式</Trans>
            </FieldLabel>
            <NativeSelect
              className="w-full min-w-0"
              id={`${prefix}-parent`}
              data-testid="reference-parent"
              value={missingParent ? "" : selected}
              disabled={saving}
              onChange={(event) =>
                setParent(data.versions[Number(event.target.value)]?.id ?? null)
              }
            >
              {missingParent && (
                <option value="" disabled>{t`请重新选择`}</option>
              )}
              <option value={-1}>{t`独立添加`}</option>
              {data.versions.map((item, i) => (
                <option
                  key={item.id}
                  value={i}
                >{t`替换「${versionName(data, item.id)}」`}</option>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">
              <Trans>
                旧版本、默认设置、情绪映射和已有绑定会保留。自动配音需要重新授权。
              </Trans>
            </p>
            {missingParent && (
              <p role="alert">
                <Trans>原版本已移除，请重新选择。</Trans>
              </p>
            )}
          </div>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor={`${prefix}-label`}>
              <Trans>版本名称</Trans>
            </FieldLabel>
            <Input
              id={`${prefix}-label`}
              data-testid="reference-label"
              disabled={saving}
              aria-invalid={labelTooLong(label)}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
            {labelTooLong(label) && (
              <p role="alert" className="text-xs text-destructive">
                <Trans>版本名称最多 60 个字符。</Trans>
              </p>
            )}
            <p className="max-h-24 overflow-auto text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              {candidate.voice.transcript}
            </p>
          </div>
          <FieldLabel
            className="flex items-start gap-2"
            htmlFor={`${prefix}-rights`}
          >
            <Checkbox
              id={`${prefix}-rights`}
              data-testid="reference-rights"
              checked={rights}
              onCheckedChange={setRights}
              disabled={saving}
            />
            <Trans>我有权使用这段录音，并已核对转写。</Trans>
          </FieldLabel>
        </>
      )}
      {feedback}
      {data && (
        <Button
          data-testid="reference-add-submit"
          className="justify-self-end"
          disabled={blocked}
          onClick={() => void add()}
        >
          {saving ? t`正在保存…` : parent ? t`保存替换版本` : t`确认添加`}
        </Button>
      )}
    </>
  );
}

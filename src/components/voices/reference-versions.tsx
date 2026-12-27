import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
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
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { VoiceTransfers } from "@/hooks/use-voice-transfers";
import {
  commands,
  type LibraryVoice,
  type NarrationCue,
  type ReferenceEdit,
  type ReferenceSet,
  type ReferenceVersion,
} from "@/lib/bindings";
import {
  formatNarrationCue,
  NARRATION_STYLE_CHOICES,
} from "@/lib/narration-style";
import { voiceRecordingSummary } from "@/lib/voices";
import { InlineVoicePreview } from "./inline-voice-preview";
import { ReferenceAudition } from "./reference-versions-audition";
import {
  labelTooLong,
  useReferenceSet,
  versionName,
} from "./reference-versions-state";

type Props = {
  voice: LibraryVoice;
  disabled: boolean;
  studio: VoiceStudio;
  transfers: VoiceTransfers;
  onChanged: () => void;
};

export function ReferenceVersions(props: Props) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            data-testid="reference-versions"
            disabled={props.disabled}
          />
        }
      >
        <Trans>参考版本</Trans>
      </DialogTrigger>
      <DialogContent scrollable="large" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            <Trans>管理「{props.voice.name}」的参考版本</Trans>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <VersionManager
            voice={props.voice}
            studio={props.studio}
            transfers={props.transfers}
            onChanged={props.onChanged}
            disabled={pending || props.disabled}
            setPending={setPending}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function VersionManager({
  voice,
  disabled,
  studio,
  transfers,
  onChanged,
  setPending,
}: Props & { setPending: (value: boolean) => void }) {
  const { t } = useLingui();
  const { data, edit, feedback, saving, loading, conflict, clearFailure } =
    useReferenceSet(voice.id);
  const [selected, setSelected] = useState<string>();
  const [status, setStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const input = useId();
  if (loading || !data) return feedback;
  const current =
    data.versions.find((v) => v.id === selected) ??
    data.versions.find((v) => v.id === data.default_version);
  if (!current)
    return (
      <p role="alert">
        <Trans>找不到默认参考版本，请检查音色文件。</Trans>
      </p>
    );
  const busy = disabled || saving || exporting || conflict;
  async function change(action: ReferenceEdit) {
    setPending(true);
    setStatus("");
    setExportFailed(false);
    try {
      const result = await edit(action);
      if (!result) return;
      if (action.type === "delete") setSelected(result.default_version);
      setStatus(
        action.type === "delete"
          ? t`已删除参考版本。`
          : action.type === "default"
            ? t`已设为默认版本。已有绑定和录音保持不变。`
            : action.type === "confirm"
              ? t`已确认听感。`
              : action.type === "map"
                ? action.version
                  ? t`已保存情绪映射。`
                  : t`已清除情绪映射。`
                : t`已保存版本名称。`,
      );
      onChanged();
    } finally {
      setPending(false);
    }
  }

  async function exportOne(version: string) {
    setPending(true);
    setExporting(true);
    setExportFailed(false);
    setStatus("");
    try {
      const task = await transfers.run(() =>
        commands.exportReferenceVersion(voice.id, version),
      );
      if (task === undefined) setExportFailed(true);
      else
        setStatus(
          task === null
            ? t`已取消导出。`
            : t`已提交单段导出，可在音色库的导出任务中查看结果。`,
        );
    } finally {
      setExporting(false);
      setPending(false);
    }
  }
  return (
    <div className="grid min-w-0 gap-4" data-testid="reference-manager">
      <div className="grid min-w-0 gap-1.5">
        <FieldLabel htmlFor={input}>
          <Trans>参考版本</Trans>
        </FieldLabel>
        <NativeSelect
          id={input}
          className="w-full min-w-0"
          data-testid="reference-version"
          value={data.versions.findIndex((row) => row.id === current.id)}
          disabled={busy}
          onChange={(event) => {
            setSelected(data.versions[Number(event.target.value)].id);
            clearFailure();
            setStatus("");
            setExportFailed(false);
          }}
        >
          {data.versions.map((item, i) => (
            <option key={item.id} value={i}>
              {[
                versionName(data, item.id),
                item.id === data.default_version && t`默认`,
                !item.available && t`录音不可用`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          <Trans>
            要添加或替换录音，请在创建音色时将克隆候选添加到已有音色。
          </Trans>
        </p>
      </div>
      <VersionDetails
        key={`details-${current.id}`}
        id={voice.id}
        data={data}
        current={current}
        busy={busy}
        exportBusy={transfers.busy}
        change={change}
        exportOne={exportOne}
      />
      {exportFailed && (
        <p role="alert" className="text-destructive">
          <Trans>未能确认导出，请查看导出任务并检查保存位置。</Trans>
        </p>
      )}
      {feedback}
      <p role="status" className="text-sm empty:hidden">
        {saving ? t`正在保存…` : status}
      </p>
      {current.available && (
        <ReferenceAudition
          key={`audition-${current.id}-${current.confirmed}`}
          id={voice.id}
          version={current}
          studio={studio}
          disabled={busy}
          setPending={setPending}
          onConfirm={(candidate) =>
            void change({ type: "confirm", version: current.id, candidate })
          }
        />
      )}
      <EmotionMappings
        key={`mappings-${current.id}`}
        data={data}
        current={current}
        busy={busy}
        change={change}
      />
    </div>
  );
}

type EditorProps = {
  data: ReferenceSet;
  current: ReferenceVersion;
  busy: boolean;
  change: (edit: ReferenceEdit) => Promise<void>;
};

function VersionDetails({
  id,
  data,
  current,
  busy,
  exportBusy,
  change,
  exportOne,
}: EditorProps & {
  id: string;
  exportBusy: boolean;
  exportOne: (version: string) => Promise<void>;
}) {
  const { t, i18n } = useLingui();
  const [action, setAction] = useState<
    "default" | "delete" | "rename" | "export"
  >();
  const [label, setLabel] = useState(current.label);
  const invalid = labelTooLong(label);
  const version = current.id;
  const isDefault = version === data.default_version;
  const isAnchor = version === data.anchor;
  const mapped = data.mappings.some((row) => row.version === version);
  const parent =
    current.parent && data.versions.find((row) => row.id === current.parent);
  const source = isAnchor
    ? t`初始录音`
    : current.source === "mic"
      ? t`麦克风录音`
      : current.source === "file"
        ? t`导入文件`
        : t`克隆候选`;
  const reason = isAnchor
    ? t`初始录音只能随整个音色删除。`
    : isDefault
      ? t`要删除此版本，请先将其他版本设为默认。`
      : mapped
        ? t`删除前请先清除此版本的情绪映射。`
        : "";
  const date =
    current.created_at == null
      ? null
      : new Date(current.created_at * 1000).toLocaleString(i18n.locale);
  function submit() {
    if (!action) return;
    if (action === "export") void exportOne(version);
    else if (action === "rename")
      void change({ type: "rename", version, label: label.trim() });
    else void change({ type: action, version });
    setAction(undefined);
  }
  return (
    <section className="grid min-w-0 gap-2.5">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
        <span>{source}</span>
        <span>{voiceRecordingSummary(current, i18n.locale)}</span>
        {date && <span>{date}</span>}
        <span>{current.confirmed ? t`听感已确认` : t`听感待确认`}</span>
      </div>
      {current.parent && (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {parent
            ? t`替换自「${versionName(data, parent.id)}」`
            : t`原版本已删除`}
        </p>
      )}
      {current.available ? (
        <InlineVoicePreview
          allowExport={false}
          name={current.label}
          label={t`播放参考版本`}
          duration={current.duration}
          disabled={busy}
          loadAudio={() => commands.previewReferenceVersion(id, version)}
        />
      ) : (
        <p role="alert" className="text-destructive">
          <Trans>录音不可用。请恢复音色文件或选择其他可用版本。</Trans>
        </p>
      )}
      <p className="max-h-32 overflow-auto text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
        {current.transcript}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          data-testid="reference-rename"
          disabled={busy}
          onClick={() => {
            setLabel(current.label);
            setAction("rename");
          }}
        >
          <Trans>重命名版本</Trans>
        </Button>
        {!isDefault && (
          <Button
            size="sm"
            variant="outline"
            data-testid="reference-default"
            disabled={busy || !current.available}
            onClick={() => setAction("default")}
          >
            <Trans>设为默认</Trans>
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          data-testid="reference-export"
          disabled={busy || exportBusy || !current.available}
          onClick={() => setAction("export")}
        >
          <Trans>导出此版本</Trans>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive"
          data-testid="reference-delete"
          disabled={busy || !!reason}
          onClick={() => setAction("delete")}
        >
          <Trans>删除版本</Trans>
        </Button>
      </div>
      {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
      {action && (
        <div className="grid min-w-0 gap-2 border-t pt-3">
          {action === "rename" ? (
            <>
              <Input
                aria-invalid={invalid}
                value={label}
                aria-label={t`版本名称`}
                data-testid="reference-rename-input"
                disabled={busy}
                onChange={(event) => setLabel(event.target.value)}
              />
              {invalid && (
                <p role="alert" className="text-xs text-destructive">
                  <Trans>版本名称最多 60 个字符。</Trans>
                </p>
              )}
            </>
          ) : (
            <p className="wrap-anywhere">
              {action === "delete"
                ? t`删除「${current.label}」的录音和转写？此操作无法撤销。`
                : action === "export"
                  ? t`音色包只包含所选版本的录音和转写，不含其他录音、收藏、授权或绑定。`
                  : t`将「${current.label}」设为新绑定的默认参考？已有绑定和录音不变。随时可将旧版本重新设为默认。`}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setAction(undefined)}
            >
              <Trans>取消</Trans>
            </Button>
            <Button
              size="sm"
              variant={action === "delete" ? "destructive" : "default"}
              data-testid="reference-action-submit"
              disabled={
                busy ||
                (action === "rename" &&
                  (invalid ||
                    !label.trim() ||
                    label.trim() === current.label)) ||
                (action === "export" && exportBusy)
              }
              onClick={submit}
            >
              {action === "delete"
                ? t`确认删除`
                : action === "export"
                  ? t`确认导出`
                  : action === "default"
                    ? t`确认设为默认`
                    : t`保存名称`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function EmotionMappings({ data, current, busy, change }: EditorProps) {
  const { t, i18n } = useLingui();
  const [cue, setCue] = useState<NarrationCue>("joy");
  const mapped = data.mappings.find((item) => item.cue === cue);
  const input = useId();
  const fallback = data.versions.find(
    (item) => item.id === data.default_version,
  );
  return (
    <section className="grid min-w-0 gap-2 border-t pt-4">
      <h3 className="font-medium">
        <Trans>情绪映射</Trans>
      </h3>
      <p className="text-xs text-muted-foreground">
        <Trans>
          绑定时勾选后才会按情绪切换。手动指定优先，未映射的情绪使用默认版本。
        </Trans>
      </p>
      {data.mappings.length > 0 &&
        (!fallback?.available || !fallback.confirmed) && (
          <p className="text-xs text-muted-foreground">
            <Trans>启用情绪切换前，请先选择可用的默认版本并确认听感。</Trans>
          </p>
        )}
      {data.mappings.map((item) => (
        <div className="flex items-center gap-3" key={item.cue}>
          <span>{formatNarrationCue(item.cue, i18n)}</span>
          <span className="min-w-0 flex-1 wrap-anywhere">
            {versionName(data, item.version)}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            data-testid={`reference-clear-${item.cue}`}
            aria-label={t`清除${formatNarrationCue(item.cue, i18n)}映射`}
            onClick={() =>
              void change({ type: "map", cue: item.cue, version: null })
            }
          >
            <Trans>清除映射</Trans>
          </Button>
        </div>
      ))}
      {current.available && current.confirmed && (
        <div className="flex flex-wrap items-center gap-2">
          <FieldLabel htmlFor={input}>
            <Trans>将当前版本用于</Trans>
          </FieldLabel>
          <NativeSelect
            id={input}
            data-testid="reference-cue"
            disabled={busy}
            value={cue}
            onChange={(event) => setCue(event.target.value as NarrationCue)}
          >
            {NARRATION_STYLE_CHOICES.map(
              (item) =>
                item !== "auto" &&
                item !== "plain" && (
                  <option key={item} value={item}>
                    {formatNarrationCue(item, i18n)}
                  </option>
                ),
            )}
          </NativeSelect>
          <Button
            size="sm"
            variant="outline"
            data-testid="reference-map"
            disabled={busy || mapped?.version === current.id}
            onClick={() =>
              void change({ type: "map", cue, version: current.id })
            }
          >
            {mapped ? t`替换映射` : t`保存映射`}
          </Button>
        </div>
      )}
    </section>
  );
}

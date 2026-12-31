import { Trans, useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Disclosure } from "@/components/disclosure";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useModelResources } from "@/hooks/use-model-resources";
import { commands, type ModelEntry } from "@/lib/bindings";
import { transcriptionModels, variantOf } from "@/lib/models";
import { InlineVoicePreview } from "./inline-voice-preview";
import { ListenClipList } from "./listen/clip-list";
import { ReviewFields } from "./listen/review-fields";
import { ListenError } from "./listen/status";
import {
  changeAudio,
  type ListenClip,
  type ListenRow,
  replaceActiveRow,
  reviewed,
  setIncluded,
  validText,
} from "./listen-batch";
import { ReferenceClipEditor } from "./reference-clip-editor";
import type { ListenHandoff } from "./use-listen-handoff";

function OptionalModel({
  title,
  entry,
  refresh,
  children,
}: {
  title: string;
  entry: ModelEntry;
  refresh: () => void;
  children: React.ReactNode;
}) {
  const prompt = (
    <InlineModelPrompt entry={entry} onReady={refresh} description={children} />
  );
  return variantOf(entry.resource) === "Missing" ? (
    <Disclosure title={title}>{prompt}</Disclosure>
  ) : (
    prompt
  );
}

export function ListenNotice({ handoff }: { handoff: ListenHandoff }) {
  const { t } = useLingui();
  const { session, sync } = handoff;
  const { source, remote, opening, error } = session;
  const finishing = session.action === "finish";
  if (opening || remote)
    return (
      <div className="grid gap-2 text-sm">
        <p role="status">
          {opening
            ? t`正在打开听声克隆…`
            : remote?.owner === "listen" && !finishing
              ? remote.capture?.waiting
                ? t`小窗正在等待说话声`
                : remote.capture
                  ? t`小窗正在录音`
                  : t`听声克隆小窗已打开`
              : t`正在接收录音…`}
        </p>
        {remote?.owner === "listen" && !finishing && (
          <Button
            type="button"
            size="sm"
            className="justify-self-start"
            onClick={() => void sync("finish")}
          >
            <Trans>停止并接回工作室</Trans>
          </Button>
        )}
        {error && (
          <p role="alert">
            <Trans>未能完成交接，已保留草稿。</Trans>{" "}
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void sync()}
            >
              <Trans>重试接收</Trans>
            </Button>
          </p>
        )}
      </div>
    );
  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        <Trans>无法打开或读取听声克隆，请重试或导入音频。</Trans>
      </p>
    );
  if (source === "checking")
    return (
      <p className="text-xs text-muted-foreground">
        <Trans>正在检查录音设备…</Trans>
      </p>
    );
  if (source === "ready") return null;
  return (
    <p className="text-xs text-muted-foreground">
      {source === "permission"
        ? t`请在系统设置中允许录音，或导入音频文件。`
        : t`未发现可用的录音设备，请检查连接或导入音频。`}
      {(source === "unavailable" || source === "permission") && (
        <Button
          type="button"
          variant="link"
          size="xs"
          onClick={() => void session.checkSources()}
        >
          <Trans>重新检测</Trans>
        </Button>
      )}
    </p>
  );
}

type EditorState = {
  pending: boolean;
  locked: boolean;
  isolating: boolean;
  setPending: (value: boolean) => void;
  setIsolating: (value: boolean) => void;
};
export function ListenEditor({
  handoff,
  pending,
  setPending,
  locked,
  isolating,
  setIsolating,
}: EditorState & {
  handoff: ListenHandoff;
}) {
  const { t } = useLingui();
  const { session } = handoff;
  const batch = session.batch;
  const [deleting, setDeleting] = useState("");
  if (!batch) return null;
  if (batch.plan)
    return (
      <section className="grid gap-3">
        <h2 className="text-sm font-medium">{batch.name}</h2>
        <ol className="divide-y text-sm">
          {batch.rows.map(({ clip, include, label }, i) => {
            const item = batch.plan?.items.find((item) => item.id === clip.id);
            const title = t`第 ${i + 1} 段`;
            const detail = clip.id === batch.primary ? t`默认参考` : label;
            return (
              <li key={clip.id} className="grid gap-1 py-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="wrap-anywhere">
                    {title}
                    {include && detail !== title && ` · ${detail}`}
                  </span>
                  <span>
                    {!item
                      ? t`未选择`
                      : item.skipped
                        ? t`已跳过`
                        : item.saved
                          ? t`已保存`
                          : t`待保存`}
                  </span>
                </div>
                <p className="line-clamp-3 wrap-anywhere text-muted-foreground">
                  {clip.transcript}
                </p>
              </li>
            );
          })}
        </ol>
      </section>
    );
  const row = batch.rows.find((r) => r.clip.id === batch.active);
  if (!row) return null;
  return (
    <section className="grid min-w-0 gap-3">
      {batch.rows.length > 1 && (
        <>
          <p className="text-xs text-muted-foreground">
            <Trans>点击片段核对内容，再勾选要保留的同一人声。</Trans>
          </p>
          <ListenClipList
            clips={batch.rows.map((row) => row.clip)}
            active={batch.active}
            disabled={pending}
            onSelect={(id) => {
              setDeleting("");
              batch.active = id;
              session.changed();
            }}
            selection={(i, title) => {
              const take = batch.rows[i];
              return (
                <Checkbox
                  aria-label={title}
                  checked={take.include}
                  disabled={pending || !reviewed(take.clip)}
                  onCheckedChange={(include) => {
                    setIncluded(batch, take, include);
                    session.changed();
                  }}
                />
              );
            }}
          />
        </>
      )}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">
          {row.clip.source_kind === "file"
            ? row.clip.original.file_name
            : row.clip.source_kind === "mic"
              ? t`麦克风`
              : t`电脑声音`}
        </span>
        {deleting === row.clip.id ? (
          <div className="flex shrink-0 gap-1">
            <Button size="xs" variant="ghost" onClick={() => setDeleting("")}>
              <Trans>取消</Trans>
            </Button>
            <Button
              size="xs"
              variant="destructive"
              disabled={pending}
              onClick={() => {
                setDeleting("");
                void handoff.remove(row);
              }}
            >
              {batch.rows.length === 1 ? t`清除草稿` : t`确认移除`}
            </Button>
          </div>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={pending}
            onClick={() => setDeleting(row.clip.id)}
          >
            <Trans>移除</Trans>
          </Button>
        )}
      </div>
      <TakeEditor
        key={row.clip.id}
        row={row}
        pending={pending}
        setPending={setPending}
        locked={locked}
        isolating={isolating}
        setIsolating={setIsolating}
        update={(next) => {
          if (
            session.closing ||
            session.batch !== batch ||
            !replaceActiveRow(batch, row, next)
          )
            return false;
          session.changed();
          return true;
        }}
      />
    </section>
  );
}

function TakeEditor({
  row,
  update,
  pending,
  setPending,
  locked,
  isolating,
  setIsolating,
}: EditorState & {
  row: ListenRow;
  update: (row: ListenRow) => boolean;
}) {
  const { t } = useLingui();
  const { clip } = row;
  const models = useModelResources("all");
  const { recommended: asrModel } = transcriptionModels(models.entries);
  const asrReady = asrModel?.resource === "Ready";
  const dialogue = models.entries.find(
    (model) => model.purpose === "reference_audio",
  );
  const [isolationError, setIsolationError] = useState("");
  const refresh = () => void models.refresh();
  const audio = clip.selected.audio;
  const [checked, setChecked] = useState("");
  const [silent, setSilent] = useState(false);
  const [asr, setAsr] = useState<"idle" | "busy" | "failed">("idle");
  const request = useRef(0);
  useLayoutEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  function revise(fields: Partial<ListenClip>, fromAsr = false) {
    request.current++;
    setAsr("idle");
    const next = { ...clip, ...fields };
    update({
      ...row,
      clip: next,
      fromAsr: fromAsr || (row.fromAsr && clip.transcript === next.transcript),
      cleared: !next.transcript && (row.cleared || !!clip.transcript),
      approve: false,
      previewStale:
        row.previewStale ||
        clip.transcript !== next.transcript ||
        !next.confirmed ||
        !next.rights,
    });
  }
  function replace(next: ListenRow) {
    // Keep only four undo steps and never release either source prematurely.
    const removed = next.history.splice(
      0,
      Math.max(0, next.history.length - 4),
    );
    if (!update(next)) {
      const audio = next.clip.selected.audio;
      if (
        ![clip.original, clip.isolated, ...row.history].some(
          (item) => item?.audio === audio,
        )
      )
        void commands.discardVoiceReferenceAudio(audio).catch(() => {});
      return;
    }
    for (const old of [...removed, clip.selected]) {
      if (
        ![
          clip.original,
          clip.isolated,
          next.clip.selected,
          ...next.history,
        ].some((item) => item?.audio === old.audio)
      )
        void commands.discardVoiceReferenceAudio(old.audio).catch(() => {});
    }
    request.current++;
    setAsr("idle");
    setPending(false);
    setChecked("");
    setSilent(false);
  }
  async function transcribe() {
    const id = ++request.current;
    setAsr("busy");
    try {
      const result = await commands.transcribeVoiceReferenceAudio(audio);
      if (id !== request.current) return;
      if (!result.text.trim()) setAsr("failed");
      else
        revise(
          {
            transcript: result.text.trim(),
            previous_text: clip.previous_text || clip.transcript,
            confirmed: false,
            played: false,
          },
          true,
        );
    } catch {
      if (id === request.current) setAsr("failed");
    }
  }
  // Transcription may complete while the host renders the cut.
  const editor = useRef({ row, replace });
  useLayoutEffect(() => {
    editor.current = { row, replace };
  });
  const autoTranscribe = useEffectEvent(() => {
    if (!isolating && !clip.transcript && !clip.confirmed && !row.cleared)
      void transcribe();
  });
  useEffect(() => {
    if (asrReady && checked === audio && !silent) autoTranscribe();
  }, [audio, asrReady, checked, silent]);
  async function isolate() {
    const id = ++request.current;
    setAsr("idle");
    setIsolating(true);
    setIsolationError("");
    try {
      const isolated = await commands.isolateVoiceReference(audio);
      if (request.current !== id) {
        void commands
          .discardVoiceReferenceAudio(isolated.audio)
          .catch(() => {});
        return;
      }
      replace(changeAudio({ ...row, clip: { ...clip, isolated } }, isolated));
    } catch (error) {
      if (request.current !== id) return;
      setIsolationError(
        typeof error === "string" ? error : "dialogue_inference_failed",
      );
    } finally {
      setIsolating(false);
    }
  }
  const active = clip.selected_isolated
    ? t`提取人声`
    : audio === clip.original.audio
      ? t`原声`
      : t`当前选段`;
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      <ListenError code={clip.error} />
      <ListenError code={isolationError} />
      {clip.limited && (
        <p role="status">
          <Trans>录制已达到 60 秒上限。</Trans>
        </p>
      )}
      {clip.interrupted && (
        <p role="status">
          <Trans>录制曾中断，请回听并检查首尾。</Trans>
        </p>
      )}
      {(clip.stage === "failed" || clip.stage === "cancelled") && (
        <p role="status">
          <Trans>处理未完成，请检查当前录音和逐字稿。</Trans>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{active}</span>
        {[clip.original, clip.isolated].map(
          (item) =>
            item &&
            item.audio !== audio && (
              <Button
                key={item.audio}
                size="xs"
                variant="outline"
                type="button"
                disabled={pending}
                onClick={() => replace(changeAudio(row, item))}
              >
                {item === clip.original ? t`选用原声` : t`选用提取人声`}
              </Button>
            ),
        )}
        {!clip.isolated &&
          dialogue?.resource === "Ready" &&
          (clip.selected.duration ?? Infinity) <= 60 && (
            <Button
              size="xs"
              variant="outline"
              disabled={pending}
              onClick={() => void isolate()}
            >
              {isolating ? t`正在提取人声…` : t`提取人声`}
            </Button>
          )}
        {row.history.length > 0 && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              replace(
                changeAudio(row, row.history[row.history.length - 1], true),
              )
            }
          >
            <Trans>撤销</Trans>
          </Button>
        )}
      </div>
      {!clip.isolated &&
        dialogue &&
        ((clip.selected.duration ?? Infinity) > 60 ? (
          <p className="text-xs text-muted-foreground">
            <Trans>剪辑至 60 秒以内可提取人声。</Trans>
          </p>
        ) : (
          dialogue.resource !== "Ready" && (
            <OptionalModel
              title={t`启用本地人声提取`}
              entry={dialogue}
              refresh={refresh}
            >
              <Trans>下载 Bandit v2 后可减弱背景音乐。也可直接使用原声。</Trans>
            </OptionalModel>
          )
        ))}
      <InlineVoicePreview
        key={`preview-${audio}`}
        variant="row"
        name={active}
        label={t`回听当前选段`}
        audioId={audio}
        duration={clip.selected.duration}
        allowExport={false}
      />
      <ReferenceClipEditor
        key={`editor-${audio}`}
        audio={audio}
        source={clip.source_kind}
        disabled={locked}
        checkedAudio={checked}
        setCheckedAudio={setChecked}
        onOffered={() => {
          row.offered = true;
        }}
        onPendingChange={setPending}
        onQuality={(fields) => {
          row.quality = fields.quality;
          setSilent(fields.silent);
          if (fields.silent)
            revise({ confirmed: false, rights: false, played: false });
        }}
        onEdit={(item, changes) => {
          const next = changeAudio(editor.current.row, item);
          if (changes.recommended) next.recommendedAudio = item.audio;
          editor.current.replace(next);
        }}
      />
      {pending && !locked && (
        <p role="status">
          <Trans>请先应用或还原剪辑，再切换或保存。</Trans>
        </p>
      )}
      <ReviewFields
        transcript={clip.transcript}
        confirmed={clip.confirmed}
        rights={clip.rights}
        disabled={pending}
        canConfirm={checked === audio && !silent}
        onChange={(fields) =>
          revise({
            ...fields,
            previous_text:
              (fields.confirmed || fields.transcript !== clip.transcript) &&
              fields.transcript.trim()
                ? fields.transcript
                : clip.previous_text,
            played: fields.transcript === clip.transcript && clip.played,
          })
        }
      />
      {clip.transcript.trim() && !validText(clip.transcript) && (
        <p role="alert">
          <Trans>请输入准确转写，最多 16384 字节。</Trans>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {clip.previous_text && clip.previous_text !== clip.transcript && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() =>
              revise({
                transcript: clip.previous_text ?? "",
                confirmed: false,
                played: false,
              })
            }
          >
            <Trans>找回上次文字</Trans>
          </Button>
        )}
        {asrReady && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={pending || asr === "busy"}
            onClick={() => void transcribe()}
          >
            {asr === "busy" ? t`正在识别…` : t`重新识别`}
          </Button>
        )}
        {asr === "failed" && (
          <p role="alert">
            <Trans>未能识别，请重试或手填。</Trans>
          </p>
        )}
      </div>
      {asrModel && !asrReady && (
        <OptionalModel
          title={t`启用本地自动识别`}
          entry={asrModel}
          refresh={refresh}
        >
          <Trans>
            下载 {asrModel.name} 后可自动生成逐字稿，也可以直接手动填写。
          </Trans>
        </OptionalModel>
      )}
    </div>
  );
}

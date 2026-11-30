import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import {
  commands,
  type GroupVoiceSetting,
  type Segment,
  type VoiceRef,
} from "@/lib/bindings";
import { sameVoice } from "@/lib/voice-audition";
import { CharacterVoicePicker } from "./character-voice-picker";

export function ChapterGroupVoicePanel({
  projectId,
  chapterId,
  versionId,
  segment,
  stale,
  onSaved,
}: {
  projectId: string;
  chapterId: string;
  versionId: string;
  segment: Segment;
  stale: boolean;
  onSaved: () => Promise<void>;
}) {
  const { t } = useLingui();
  const [settings, setSettings] = useState<GroupVoiceSetting[] | null>(null);
  const [picker, setPicker] = useState<"shared" | "override" | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState<"update" | "refresh" | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const mounted = useRef(false);
  const resources = useModelResources();
  const studio = useVoiceStudio();

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry counter refreshes the same chapter settings.
  useEffect(() => {
    mounted.current = true;
    let current = true;
    setLoadError(false);
    void commands.chapterGroupVoices(projectId, chapterId).then(
      (result) => {
        if (current) setSettings(result);
      },
      () => {
        if (current) setLoadError(true);
      },
    );
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [projectId, chapterId, readAttempt]);

  if (segment.attribution.state !== "group") return null;
  const { group } = segment.attribution;
  const matches =
    settings?.filter((setting) => setting.groupId === group.id) ?? [];
  const shared =
    matches.find((setting) => setting.range === null)?.voice ?? null;
  const override =
    matches.find(
      ({ range }) =>
        range?.start === segment.range.start && range.end === segment.range.end,
    )?.voice ?? null;
  const labelFor = (voice: VoiceRef) => {
    if (voice.kind === "library") return voice.id;
    const model = resources.entries.find(
      (entry) => entry.backend === voice.backend && entry.model === voice.model,
    );
    return (
      model?.voice_catalog.find(({ id }) => id === voice.voice)?.name ??
      voice.voice
    );
  };
  const sharedLabel = t`群体共用音色`;
  const overrideLabel = t`本句音色`;
  const canEdit = settings !== null && !loadError && !stale && !busy;

  async function save(scope: "shared" | "override", voice: VoiceRef | null) {
    if (!canEdit) return;
    const expected = scope === "shared" ? shared : override;
    if (
      (!expected && !voice) ||
      (expected && voice && sameVoice(expected, voice))
    ) {
      setPicker(null);
      return;
    }
    setBusy(true);
    setSaveError(null);
    let committed = false;
    try {
      const updated = await commands.chapterGroupVoiceEdit(
        projectId,
        chapterId,
        {
          versionId,
          groupId: group.id,
          segmentId: scope === "override" ? segment.id : null,
          expected,
          voice,
        },
      );
      committed = true;
      if (mounted.current) {
        setSettings(updated);
        setPicker(null);
      }
      await onSaved();
    } catch {
      if (mounted.current) setSaveError(committed ? "refresh" : "update");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">
        <Trans>群体配音</Trans>
      </h3>
      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <Trans>无法读取群体音色。</Trans>
          <Button
            size="xs"
            variant="outline"
            onClick={() => setReadAttempt((value) => value + 1)}
          >
            <Trans>重新读取</Trans>
          </Button>
        </div>
      ) : !settings ? (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在读取音色…</Trans>
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-sm wrap-anywhere">
              <p>{sharedLabel}</p>
              <p className="text-xs text-muted-foreground">
                {shared ? labelFor(shared) : t`默认使用旁白音色`}
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={!canEdit}
                onClick={() => setPicker(picker === "shared" ? null : "shared")}
              >
                <Trans>设置共用音色</Trans>
              </Button>
              {shared && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canEdit}
                  onClick={() => void save("shared", null)}
                >
                  <Trans>改用旁白音色</Trans>
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-sm wrap-anywhere">
              <p>{overrideLabel}</p>
              <p className="text-xs text-muted-foreground">
                {override ? labelFor(override) : t`使用共用音色`}
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="outline"
                disabled={!canEdit}
                onClick={() =>
                  setPicker(picker === "override" ? null : "override")
                }
              >
                <Trans>单句换声</Trans>
              </Button>
              {override && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canEdit}
                  onClick={() => void save("override", null)}
                >
                  <Trans>恢复共用音色</Trans>
                </Button>
              )}
            </div>
          </div>
          {picker && (
            <CharacterVoicePicker
              key={picker}
              libraryVoices={[]}
              models={resources.entries}
              busy={busy || resources.loading || !!resources.error}
              studio={studio}
              current={picker === "shared" ? shared : override}
              targetLabel={picker === "shared" ? sharedLabel : overrideLabel}
              workspaceId={projectId}
              targetKey={JSON.stringify([
                chapterId,
                group.id,
                picker,
                picker === "override" ? segment.id : null,
              ])}
              modelsLoading={resources.loading}
              modelsError={!!resources.error}
              onModelsRetry={() => void resources.refresh()}
              production
              selectImmediately
              defaultOpen
              onPick={(voice) => void save(picker, voice)}
            />
          )}
        </>
      )}
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError === "refresh" ? (
            <Trans>音色绑定已保存，无法刷新章节音频状态。</Trans>
          ) : (
            <Trans>音色更新未确认，请重新读取后再试。</Trans>
          )}{" "}
          <Button
            size="xs"
            variant="link"
            onClick={() => {
              if (saveError === "refresh") {
                void onSaved().then(
                  () => {
                    if (mounted.current) setSaveError(null);
                  },
                  () => {},
                );
              } else {
                setReadAttempt((value) => value + 1);
                setSaveError(null);
              }
            }}
          >
            <Trans>重新读取</Trans>
          </Button>
        </p>
      )}
    </section>
  );
}

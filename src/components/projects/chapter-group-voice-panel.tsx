import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useChapterVoiceBindings } from "@/hooks/use-chapter-voice-bindings";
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
  renderStyle,
}: {
  projectId: string;
  chapterId: string;
  versionId: string;
  segment: Segment;
  stale: boolean;
  onSaved: () => Promise<void>;
  renderStyle: (voice: VoiceRef | null) => ReactNode;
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
  const { bindings, failed, reading } = useChapterVoiceBindings(projectId);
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
  const effectiveVoice = override ?? shared;
  const narrator = bindings.find(
    ({ target, validity }) =>
      target.kind === "narrator" && validity === "valid",
  );
  const fallback =
    !failed && !reading && settings && !loadError ? narrator?.voice : null;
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

  const panel = (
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
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              {effectiveVoice ? labelFor(effectiveVoice) : t`默认使用旁白音色`}
            </span>
            <Button
              size="xs"
              variant="outline"
              disabled={!canEdit}
              onClick={() => setPicker(picker ? null : "override")}
            >
              <Trans>换个声音</Trans>
            </Button>
          </div>
          {picker && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={picker === "shared"}
                  disabled={!canEdit}
                  onChange={(event) =>
                    setPicker(event.target.checked ? "shared" : "override")
                  }
                />
                <Trans>应用到这组台词</Trans>
              </label>
              {(picker === "shared" ? shared : override) && (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canEdit}
                  onClick={() => void save(picker, null)}
                >
                  {picker === "shared" ? t`改用旁白音色` : t`恢复共用音色`}
                </Button>
              )}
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
                onPick={(voice) => void save(picker, voice)}
              />
            </>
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
  return (
    <>
      {renderStyle(effectiveVoice ?? fallback ?? null)}
      <Separator />
      {panel}
    </>
  );
}

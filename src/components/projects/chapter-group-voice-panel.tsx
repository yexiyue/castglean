import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { useChapterVoiceBindings } from "@/hooks/use-chapter-voice-bindings";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import {
  type ByteRange,
  type Chapter,
  commands,
  type FrozenVersions,
  type GroupVoiceSetting,
  type Segment,
  type VoiceRef,
} from "@/lib/bindings";
import { sameVoice } from "@/lib/voice-audition";
import {
  ChapterVoiceAuditions,
  useChapterVoiceAudition,
} from "./chapter-voice-auditions";
import { CharacterVoicePicker } from "./character-voice-picker";

export function ChapterGroupVoicePanel({
  projectId,
  chapter,
  sourceRange,
  versionId,
  segment,
  stale,
  onSaved,
  renderStyle,
}: {
  projectId: string;
  chapter: Chapter;
  sourceRange?: ByteRange;
  versionId: string;
  segment: Segment;
  stale: boolean;
  onSaved: () => Promise<void>;
  renderStyle: (
    voice: VoiceRef | null,
    versions?: FrozenVersions | null,
  ) => ReactNode;
}) {
  const { t } = useLingui();
  const sharedVoiceId = useId();
  const chapterId = chapter.id;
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
  const audition = useChapterVoiceAudition({
    projectId,
    chapter,
    key: JSON.stringify(["group", segment.id, picker]),
    sourceRange: sourceRange ?? segment.range,
    studio,
    models: resources.entries,
  });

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
              <FieldLabel htmlFor={sharedVoiceId} className="font-normal">
                <Checkbox
                  id={sharedVoiceId}
                  checked={picker === "shared"}
                  disabled={!canEdit}
                  onCheckedChange={(checked) =>
                    setPicker(checked ? "shared" : "override")
                  }
                />
                <Trans>应用到这组台词</Trans>
              </FieldLabel>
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
                key={audition.scope}
                libraryVoices={[]}
                models={resources.entries}
                busy={
                  !canEdit ||
                  audition.reading ||
                  studio.pending ||
                  resources.loading ||
                  !!resources.error
                }
                studio={studio}
                current={picker === "shared" ? shared : override}
                targetLabel={picker === "shared" ? sharedLabel : overrideLabel}
                workspaceId={projectId}
                targetKey={audition.scope}
                modelsLoading={resources.loading}
                modelsError={!!resources.error}
                onModelsRetry={() => void resources.refresh()}
                onAudition={audition.generate}
                onPick={(edit) => {
                  if (edit.type === "bind") void save(picker, edit.voice);
                }}
              />
              <ChapterVoiceAuditions
                studio={studio}
                models={resources.entries}
                audition={audition}
                visible
                busy={!canEdit || audition.reading}
                voice={picker === "shared" ? shared : override}
                bind={canEdit ? (voice) => void save(picker, voice) : undefined}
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
      {renderStyle(
        effectiveVoice ?? fallback ?? null,
        !effectiveVoice && fallback ? narrator?.cloneRoute?.versions : null,
      )}
      <Separator />
      {panel}
    </>
  );
}

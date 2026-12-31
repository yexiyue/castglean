import { Trans } from "@lingui/react/macro";
import { useLayoutEffect, useRef, useState } from "react";
import { StudioJobFeedback } from "@/components/voices/studio-job-feedback";
import { useVoicePlayer } from "@/components/voices/voice-player";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  type ByteRange,
  type Chapter,
  type ChapterAudioDeviceChoice,
  commands,
  type LibraryVoice,
  type ModelEntry,
  type VoiceRef,
} from "@/lib/bindings";
import { playVoiceRef, sameVoice } from "@/lib/voice-audition";

export function useChapterVoiceAudition({
  projectId,
  mode = "multi_role",
  chapter,
  key,
  device,
  sourceRange,
  studio,
  models,
}: {
  projectId: string;
  mode?: "narrator" | "multi_role";
  chapter: Chapter;
  key: string;
  device?: ChapterAudioDeviceChoice | null;
  sourceRange: ByteRange | null | undefined;
  studio: VoiceStudio;
  models: ModelEntry[];
}) {
  const player = useVoicePlayer();
  const readingAudition = useRef<{ scope: string } | null>(null);
  const [auditionReading, setAuditionReading] = useState(false);
  const [auditionReadFailed, setAuditionReadFailed] = useState<string | null>(
    null,
  );
  const auditionRange = {
    start: Math.max(chapter.start, sourceRange?.start ?? chapter.start),
    end: Math.min(chapter.end, sourceRange?.end ?? chapter.end),
  };
  const auditionScope = JSON.stringify([
    "chapter-voice",
    mode,
    projectId,
    chapter.id,
    key,
    auditionRange.start,
    auditionRange.end,
  ]);
  useLayoutEffect(
    () => () => {
      if (readingAudition.current?.scope === auditionScope) {
        readingAudition.current = null;
        setAuditionReading(false);
      }
    },
    [auditionScope],
  );
  async function generateAudition(
    choice: VoiceRef,
    clone?: ModelEntry,
    version?: string,
  ) {
    if (readingAudition.current || (choice.kind === "library" && !clone))
      return;
    const request = { scope: auditionScope };
    readingAudition.current = request;
    setAuditionReading(true);
    setAuditionReadFailed(null);
    try {
      const text = await commands.chapterAnalysisAuditionText(
        projectId,
        chapter.id,
        auditionRange,
      );
      if (readingAudition.current !== request) return;
      playVoiceRef({
        voice: choice,
        device,
        clone,
        version,
        studio,
        player,
        models,
        scope: auditionScope,
        book: { projectId, chapterId: chapter.id, range: auditionRange, mode },
        text,
      });
    } catch {
      if (readingAudition.current === request)
        setAuditionReadFailed(auditionScope);
    } finally {
      if (readingAudition.current === request) {
        readingAudition.current = null;
        setAuditionReading(false);
      }
    }
  }
  return {
    player,
    scope: auditionScope,
    reading: auditionReading,
    readFailed: auditionReadFailed === auditionScope,
    generate: generateAudition,
  };
}

/** Only follow a new result in the open panel. Its player can replace a shorter
 * progress row after synthesis. Stop following as soon as the reader scrolls. */
function useAuditionReveal(scope: string | null, id: number, failed: boolean) {
  const anchor = useRef<HTMLDivElement>(null);
  const previous = useRef({ scope, id, failed });
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { scope, id, failed };
    const node = anchor.current;
    if (!node || !scope || scope !== last.scope) return;
    if (failed ? last.failed : id <= last.id) return;

    let top: number | undefined;
    const follow = new ResizeObserver(() => {
      const rect = node.getBoundingClientRect();
      if (!rect.height || (top !== undefined && Math.abs(rect.top - top) > 1)) {
        follow.disconnect();
        return;
      }
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
      top = node.getBoundingClientRect().top;
    });
    follow.observe(node);
    return () => follow.disconnect();
  }, [scope, id, failed]);
  return anchor;
}

export function ChapterVoiceAuditions({
  studio,
  models,
  audition,
  visible,
  busy,
  voice,
  libraryVoices,
  bind,
}: {
  studio: VoiceStudio;
  models: ModelEntry[];
  audition: ReturnType<typeof useChapterVoiceAudition>;
  visible: boolean;
  busy: boolean;
  voice: VoiceRef | null | undefined;
  libraryVoices?: LibraryVoice[];
  bind?: (voice: VoiceRef) => void;
}) {
  const { player, scope: auditionScope, readFailed } = audition;
  const auditions = visible
    ? studio.jobs.filter((job) => studio.scopeForJob(job.id) === auditionScope)
    : [];
  const newest = auditions.at(-1);
  const anchor = useAuditionReveal(
    visible && !studio.loading ? auditionScope : null,
    newest?.id ?? 0,
    readFailed,
  );
  return (
    <>
      {visible && readFailed && (
        <div ref={anchor} role="alert" className="text-xs text-destructive">
          <Trans>无法读取可用于试听的原文。</Trans>
        </div>
      )}
      {auditions.length > 0 && (
        <div className="flex min-w-0 shrink-0 flex-col gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            <Trans>本段试听</Trans>
          </h4>
          {studio.error && (
            <p role="alert" className="text-xs text-destructive">
              <Trans>音色操作未完成</Trans>
            </p>
          )}
          <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-md bg-muted/35 px-3 py-2.5">
            {[...auditions].reverse().map((job) => {
              const { request } = job;
              if (
                request.kind !== "audition" ||
                request.voice.kind === "candidate"
              )
                return null;
              const source = request.voice;
              const model = models.find(
                (entry) =>
                  entry.backend === request.backend &&
                  entry.model === request.model,
              );
              const name =
                source.kind === "preset"
                  ? (model?.voice_catalog.find(
                      (entry) => entry.id === source.voice,
                    )?.name ?? source.voice)
                  : (libraryVoices?.find((asset) => asset.id === source.id)
                      ?.name ?? source.id);
              const choice: VoiceRef =
                source.kind === "library"
                  ? source
                  : {
                      kind: "preset",
                      backend: request.backend,
                      model: request.model,
                      voice: source.voice,
                    };
              return (
                <StudioJobFeedback
                  key={job.id}
                  job={job}
                  busy={busy || studio.pending}
                  compact={{
                    anchor: !readFailed && job === newest ? anchor : undefined,
                    name,
                    model: model?.name ?? request.model,
                    onBind:
                      bind &&
                      choice.kind === "preset" &&
                      (!voice || !sameVoice(voice, choice))
                        ? () => bind(choice)
                        : undefined,
                  }}
                  onCancel={() =>
                    void studio.run(() => commands.cancelVoiceJob(job.id))
                  }
                  onRetry={() =>
                    void studio.start(request, null, auditionScope)
                  }
                  onDismiss={() =>
                    void studio.run(async () => {
                      if (job.audio && player.activeId === job.audio)
                        await player.stop();
                      await commands.dismissVoiceJob(job.id);
                    })
                  }
                />
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

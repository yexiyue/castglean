import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { InlineVoicePreview } from "@/components/voices/inline-voice-preview";
import { TtsRatingButtons } from "@/components/voices/tts-rating";
import {
  type BindingAdoptionSource,
  type BindingTarget,
  type ComparisonView_Serialize as ComparisonView,
  commands,
  type VoiceRef,
} from "@/lib/bindings";

export function CastingBlindComparison({
  projectId,
  runId,
  target,
  voices,
  onAdopt,
}: {
  projectId: string;
  runId: string;
  target: BindingTarget;
  voices: VoiceRef[];
  onAdopt: (voice: VoiceRef, source: BindingAdoptionSource) => Promise<void>;
}) {
  const { t } = useLingui();
  const [view, setView] = useState<ComparisonView | null>(null);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [readAttempt, setReadAttempt] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [hasOlder, setHasOlder] = useState(false);
  const [text, setText] = useState("");
  const [offset, setOffset] = useState(0);
  const request = useRef<{ key: string; id: string } | null>(null);
  const voteHintId = useId();
  const ballot = useRef<{ key: string; id: string } | null>(null);
  const scope = JSON.stringify(target);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A read retry refreshes the same artifact.
  useEffect(() => {
    const currentTarget = JSON.parse(scope) as BindingTarget;
    let current = true;
    setLoading(true);
    setReadFailed(false);
    void commands
      .ttsComparisonHistory(projectId, runId, currentTarget, historyIndex)
      .then(([record, older]) => {
        if (!current) return;
        setView(record);
        setHasOlder(older);
        setFailed(false);
      })
      .catch(() => {
        if (current) setReadFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [projectId, runId, scope, readAttempt, historyIndex]);

  async function run(operation: () => Promise<void>) {
    setPending(true);
    setFailed(false);
    try {
      await operation();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  async function generate() {
    let comparison = view;
    if (!comparison) {
      const pair = [
        voices[offset % voices.length],
        voices[(offset + 1) % voices.length],
      ];
      const key = JSON.stringify([pair, text]);
      if (request.current?.key !== key)
        request.current = { key, id: crypto.randomUUID() };
      comparison = await commands.ttsComparisonCreate({
        id: request.current.id,
        projectId,
        runId,
        target,
        voices: pair,
        text: text.trim() || null,
      });
      setView(comparison);
    }
    setView(await commands.ttsComparisonGenerate(projectId, comparison.id));
  }

  const allReady = view?.clips.every((clip) => clip.ready) ?? false;
  const canVote =
    allReady && (view?.clips.every((clip) => clip.played) ?? false);
  const disabled = pending || loading || readFailed;
  return (
    <section aria-label={t`双样本盲听`} className="flex min-w-0 flex-col gap-2">
      {!view && !loading && !readFailed && voices.length >= 2 && (
        <>
          <Textarea
            rows={2}
            maxLength={120}
            aria-label={t`盲听文本`}
            placeholder={t`默认使用角色台词，可改为自定义试听文本`}
            value={text}
            disabled={disabled}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => void run(generate)}
            >
              <Trans>生成两段试听</Trans>
            </Button>
            {voices.length > 2 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  setOffset((value) => (value + 1) % voices.length)
                }
              >
                <Trans comment="Use a different candidate pair for a blind audio comparison">
                  换一组候选
                </Trans>
              </Button>
            )}
          </div>
        </>
      )}
      {!view && !loading && !readFailed && voices.length < 2 && (
        <p className="text-xs text-muted-foreground">
          <Trans>盲听需要两个可合成的候选音色。</Trans>
        </p>
      )}
      {/* 每段自成一块：试听一行，揭晓后的身份与采用同行，评价在其下，不在窄面板里折成数行。 */}
      {view?.clips.map((clip) => {
        const label = clip.side === "a" ? t`试听 A` : t`试听 B`;
        let acknowledging = clip.played;
        return (
          <div
            key={view.id + clip.side}
            className="flex flex-col gap-1.5 border-t border-border/60 py-2 first:border-t-0 first:pt-0"
          >
            <InlineVoicePreview
              showLabel
              label={label}
              name={label}
              disabled={disabled || !clip.ready}
              loadAudio={() =>
                commands.ttsComparisonAudio(projectId, view.id, clip.side)
              }
              onStarted={(audio) => {
                if (acknowledging) return;
                acknowledging = true;
                void commands
                  .ttsComparisonPlayed(projectId, view.id, clip.side, audio)
                  .then(() =>
                    setView((current) =>
                      current?.id === view.id
                        ? {
                            ...current,
                            clips: current.clips.map((item) =>
                              item.side === clip.side
                                ? { ...item, played: true }
                                : item,
                            ),
                          }
                        : current,
                    ),
                  )
                  .catch(() => {
                    acknowledging = false;
                    setFailed(true);
                  });
              }}
            />
            {clip.identity && (
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs wrap-break-word">
                  {clip.identity.label} · {clip.identity.model}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  className="shrink-0"
                  disabled={disabled}
                  onClick={() => {
                    const identity = clip.identity;
                    if (identity)
                      void run(() =>
                        onAdopt(identity.voice, {
                          kind: "comparison",
                          comparisonId: view.id,
                          side: clip.side,
                        }),
                      );
                  }}
                >
                  <Trans>采用绑定</Trans>
                </Button>
              </div>
            )}
            {clip.played && clip.ready && (
              <fieldset className="min-w-0">
                <legend className="sr-only">{t`${label}的评价`}</legend>
                <TtsRatingButtons
                  rating={clip.rating}
                  pending={disabled}
                  onChange={(rating) =>
                    void run(async () => {
                      setView(
                        await commands.ttsComparisonRate(
                          projectId,
                          view.id,
                          clip.side,
                          rating,
                        ),
                      );
                    })
                  }
                />
              </fieldset>
            )}
          </div>
        );
      })}
      {view && allReady && (
        <div className="flex flex-col gap-1.5">
          <p id={voteHintId} className="text-xs text-muted-foreground">
            {canVote ? (
              <Trans comment="两段都听过后的投票提示">听完两段后选择</Trans>
            ) : (
              <Trans comment="尚未听完两段时的投票提示">
                听完两段后才能选择
              </Trans>
            )}
          </p>
          <ToggleGroup
            variant="outline"
            spacing={0}
            aria-labelledby={voteHintId}
            className="w-full"
            value={view.vote ? [view.vote] : []}
            disabled={disabled || !canVote}
            onValueChange={(next) => {
              const vote = next[0];
              if (vote !== "a" && vote !== "b" && vote !== "tie") return;
              void run(async () => {
                const key = JSON.stringify([view.id, vote]);
                if (ballot.current?.key !== key)
                  ballot.current = { key, id: crypto.randomUUID() };
                setView(
                  await commands.ttsComparisonVote(
                    projectId,
                    view.id,
                    vote,
                    ballot.current.id,
                  ),
                );
              });
            }}
          >
            <ToggleGroupItem value="a" className="flex-1">
              <Trans>更喜欢 A</Trans>
            </ToggleGroupItem>
            <ToggleGroupItem value="b" className="flex-1">
              <Trans>更喜欢 B</Trans>
            </ToggleGroupItem>
            <ToggleGroupItem value="tie" className="flex-1">
              <Trans>无明显差别</Trans>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}
      {view && !allReady && !disabled && (
        <Button
          size="sm"
          variant="outline"
          className="w-fit"
          onClick={() => void run(generate)}
        >
          <Trans>重试未完成样本</Trans>
        </Button>
      )}
      {view && historyIndex === 0 && !disabled && voices.length >= 2 && (
        <Button
          size="xs"
          variant="ghost"
          className="w-fit"
          onClick={() => {
            request.current = null;
            setHasOlder(true);
            setOffset((value) => (value + 1) % voices.length);
            setView(null);
          }}
        >
          <Trans>发起新一轮盲听</Trans>
        </Button>
      )}
      {view && (hasOlder || historyIndex > 0) && (
        <div className="flex flex-wrap gap-1">
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled || !hasOlder}
            onClick={() => setHistoryIndex(historyIndex + 1)}
          >
            <Trans>上一轮盲听</Trans>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled || historyIndex === 0}
            onClick={() => setHistoryIndex(historyIndex - 1)}
          >
            <Trans>下一轮盲听</Trans>
          </Button>
        </div>
      )}
      {readFailed && (
        <Button
          size="xs"
          variant="outline"
          className="w-fit"
          onClick={() => setReadAttempt((attempt) => attempt + 1)}
        >
          <Trans>重新读取盲听记录</Trans>
        </Button>
      )}
      {loading && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在读取盲听记录…</Trans>
        </p>
      )}
      {pending && !allReady && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在生成盲听样本…</Trans>
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>盲听操作失败，请重试。</Trans>
        </p>
      )}
    </section>
  );
}

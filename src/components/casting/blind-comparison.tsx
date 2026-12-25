import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { InlineVoicePreview } from "@/components/voices/inline-voice-preview";
import { TtsRatingButtons } from "@/components/voices/tts-rating";
import {
  type AuditionPassage,
  type BindingAdoptionSource,
  type BindingTarget,
  type ComparisonView_Serialize as ComparisonView,
  commands,
  type VoiceRef,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { captureAnalyticsEvent } from "@/lib/telemetry";

type Attempt = { key: string; id: string };
type ComparisonDraft = {
  text?: string;
  offset: number;
  previousId?: string;
  request?: Attempt;
  ballot?: Attempt;
};

export function CastingBlindComparison({
  inline,
  projectId,
  runId,
  passage,
  target,
  voices,
  adoptionDisabled,
  onAdopt,
}: {
  inline: boolean;
  projectId: string;
  runId: string;
  passage?: AuditionPassage | null;
  target: BindingTarget;
  voices: VoiceRef[];
  adoptionDisabled: boolean;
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
  const [draft, setDraft] = useWorkspaceState<ComparisonDraft>(
    projectId,
    JSON.stringify(["blind-comparison", runId, target]),
    { offset: 0 },
  );
  const { text: editedText, offset } = draft;
  const paragraph =
    passage?.kind === "available" ? Array.from(passage.text) : [];
  const text = editedText ?? paragraph.slice(0, 120).join("");
  const textId = useId();
  const limitId = useId();
  const truncated = paragraph.length > 120 && editedText === undefined;
  const voteHintId = useId();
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
        // An unsent new round can sit above the most recent saved comparison.
        const drafting =
          historyIndex === 0 &&
          record !== null &&
          record.id === draft.previousId;
        setView(drafting ? null : record);
        setHasOlder(drafting || older);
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
  }, [projectId, runId, scope, readAttempt, historyIndex, draft.previousId]);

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

  function requestId(kind: "request" | "ballot", key: string): string {
    const existing = draft[kind];
    if (existing?.key === key) return existing.id;
    const id = crypto.randomUUID();
    setDraft((prev) => ({ ...prev, [kind]: { key, id } }));
    return id;
  }

  function nextPair() {
    setDraft((prev) => ({
      ...prev,
      offset: (prev.offset + 1) % voices.length,
      previousId: view?.id ?? prev.previousId,
      request: undefined,
    }));
  }

  async function generate() {
    let comparison = view;
    if (!comparison) {
      const pair = [
        voices[offset % voices.length],
        voices[(offset + 1) % voices.length],
      ];
      // A default passage is revalidated by the host. Bind retries to the wire
      // value even if a user types exactly the same words into the editor.
      const submittedText = editedText?.trim() || null;
      comparison = await commands.ttsComparisonCreate({
        id: requestId("request", JSON.stringify([pair, submittedText])),
        projectId,
        runId,
        target,
        voices: pair,
        text: submittedText,
      });
      setView(comparison);
    }
    setView(await commands.ttsComparisonGenerate(projectId, comparison.id));
    captureAnalyticsEvent("casting_blind_compare_used", {
      action: "generate",
    });
  }

  const allReady = view?.clips.every((clip) => clip.ready) ?? false;
  const canVote =
    allReady && (view?.clips.every((clip) => clip.played) ?? false);
  const disabled = pending || loading || readFailed;
  return (
    <section aria-label={t`双样本盲听`} className="flex min-w-0 flex-col gap-2">
      {!view && !loading && !readFailed && voices.length >= 2 && (
        <>
          <Field className="gap-1">
            <FieldLabel
              htmlFor={textId}
              className="sr-only"
            >{t`盲听文本`}</FieldLabel>
            <Textarea
              id={textId}
              rows={2}
              aria-describedby={truncated ? limitId : undefined}
              placeholder={
                passage
                  ? t`请输入试听文本`
                  : t`默认使用角色台词，可改为自定义试听文本`
              }
              value={text}
              disabled={disabled}
              onChange={(event) => {
                const text = Array.from(event.currentTarget.value)
                  .slice(0, 120)
                  .join("");
                setDraft((prev) => ({ ...prev, text }));
              }}
            />
            {truncated && (
              <FieldDescription id={limitId} className="text-xs">
                <Trans>盲听使用本段前 120 个字</Trans>
              </FieldDescription>
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={disabled || (!!passage && !text.trim())}
              onClick={() => void run(generate)}
            >
              <Trans>生成两段试听</Trans>
            </Button>
            {voices.length > 2 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={nextPair}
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
              variant={inline ? "row" : "player"}
              showLabel
              allowExport={false}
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
                  disabled={disabled || adoptionDisabled}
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
              <FieldSet className="block min-w-0">
                <FieldLegend className="sr-only">{t`${label}的评价`}</FieldLegend>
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
              </FieldSet>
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
                setView(
                  await commands.ttsComparisonVote(
                    projectId,
                    view.id,
                    vote,
                    requestId("ballot", JSON.stringify([view.id, vote])),
                  ),
                );
                captureAnalyticsEvent("casting_blind_compare_used", {
                  action: "vote",
                });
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
            nextPair();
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

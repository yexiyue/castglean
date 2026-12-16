import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { ErrorState } from "@/components/assistant-ui/elements/error-state";
import {
  CastingDesign,
  castingDesignScope,
} from "@/components/assistant-ui/tools/casting-design";
import type { DomainToolContextValue } from "@/components/assistant-ui/tools/domain-tool-context";
import { CastingSuggestionPanel } from "@/components/casting/suggestion-panel";
import { AuditionText } from "@/components/voices/audition-text";
import {
  ChevronDownIcon,
  ExternalLinkIcon,
  UsersRoundIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useBindingOperations } from "@/hooks/use-binding-operations";
import { useModelResources } from "@/hooks/use-model-resources";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import {
  type BindingStateView_Serialize,
  type BindingTarget,
  commands,
  type ProfileView_Serialize,
  type ResultReference,
  type SuggestionView_Serialize,
} from "@/lib/bindings";
import { sameTarget } from "@/lib/voice-audition";

/**
 * Keep the lead voice playable while the user compares other candidates.
 * Bindings, audio references and saved designs come from the character center commands.
 */
export function CastingResultSurface({
  reference,
  context,
}: {
  reference: ResultReference;
  context: DomainToolContextValue;
}) {
  const { t } = useLingui();
  const modelResources = useModelResources();
  const models =
    modelResources.loading || modelResources.error
      ? undefined
      : modelResources.entries;
  const studio = useVoiceStudio();
  const bindingOperations = useBindingOperations(context.projectId);
  const [suggestion, setSuggestion] = useState<SuggestionView_Serialize | null>(
    null,
  );
  const [bindings, setBindings] = useState<BindingStateView_Serialize[]>([]);
  const [profiles, setProfiles] = useState<ProfileView_Serialize[]>([]);
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState<BindingTarget | null>(null);
  // Read again on version bumps (workspace returns, adoption elsewhere) and
  // after in-card adoption so both surfaces show one authoritative state.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Mutable domain state revalidates on version bumps.
  useEffect(() => {
    let live = true;
    setFailed(false);
    setReading(true);
    async function read() {
      const [nextSuggestion, nextBindings, nextProfiles] = await Promise.all([
        commands.voiceBindingSuggestion(context.projectId, reference.id),
        commands.voiceBindingBindings(context.projectId),
        commands.voiceBindingProfiles(context.projectId),
      ]);
      if (!live) return;
      if (!nextSuggestion) throw new Error("not_found");
      setSuggestion(nextSuggestion);
      setBindings(nextBindings);
      setProfiles(nextProfiles);
    }
    void read()
      .catch(() => {
        if (live) setFailed(true);
      })
      .finally(() => {
        if (live) setReading(false);
      });
    return () => {
      live = false;
    };
  }, [
    context.projectId,
    reference.id,
    revision,
    context.version,
    bindingOperations.completion,
  ]);
  const stale = suggestion
    ? suggestion.charactersStale || suggestion.catalogStale
    : false;
  const sharedText = suggestion && commonRecordingText(suggestion.previews);
  return (
    <Card size="sm" data-casting-review={reference.id} variant="muted">
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5 font-semibold">
          <UsersRoundIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <Trans>选角建议</Trans>
        </CardTitle>
        {suggestion && context.onReview ? (
          <CardAction>
            <Button
              size="xs"
              variant="ghost"
              className="text-muted-foreground"
              aria-label={t`在角色中心打开`}
              onClick={(event) =>
                context.onReview?.(reference, event.currentTarget)
              }
            >
              <Trans>角色中心</Trans>
              <ExternalLinkIcon data-icon="inline-end" />
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-2">
        {suggestion?.audition?.kind === "unavailable" && (
          <p role="alert" className="text-xs text-destructive">
            <Trans>无法读取可用于试听的原文。</Trans>
          </p>
        )}
        {stale ? (
          <p className="text-xs text-warning-foreground">
            <Trans>目录或角色身份在建议生成后有变化，采用前请核对。</Trans>
          </p>
        ) : null}
        {reading && !suggestion ? (
          <p role="status" className="px-0 py-1 text-xs text-muted-foreground">
            <Trans>正在读取选角建议…</Trans>
          </p>
        ) : null}
        {suggestion && modelResources.loading && (
          <p role="status" className="text-xs text-muted-foreground">
            <Trans>正在读取模型目录…</Trans>
          </p>
        )}
        {failed || modelResources.error ? (
          <ErrorState
            title={
              modelResources.error
                ? t`模型资源读取失败。`
                : t`选角建议读取未完成，已有内容可能过时。`
            }
            retryLabel={t`重新读取`}
            retrying={reading || modelResources.loading}
            onRetry={() => {
              if (modelResources.error) void modelResources.refresh();
              if (failed) setRevision((value) => value + 1);
            }}
          />
        ) : null}
        {sharedText && (
          <div className="text-muted-foreground">
            <AuditionText text={sharedText} />
          </div>
        )}
        {suggestion
          ? suggestion.targets.map((entry) => {
              const binding =
                bindings.find((item) =>
                  sameTarget(item.target, entry.target),
                ) ?? null;
              const profile =
                profiles.find((item) =>
                  sameTarget(item.target, entry.target),
                ) ?? null;
              const open =
                expanded !== null && sameTarget(expanded, entry.target);
              const name =
                entry.target.kind === "narrator"
                  ? t`旁白`
                  : targetName(entry.target, context);
              // Existing audio and binding receipts do not require synthesis weights.
              const disabled = reading || failed;
              const scope = castingDesignScope(
                context.projectId,
                suggestion.runId,
                entry.target,
              );
              const designedCandidates = studio.candidates.filter((candidate) =>
                studio.jobs.some(
                  (job) =>
                    job.state === "Succeeded" &&
                    job.candidate === candidate.id &&
                    studio.scopeForJob(job.id) === scope,
                ),
              );
              const preview = suggestion.previews.find((item) =>
                sameTarget(item.target, entry.target),
              );
              const hasDesignAudio =
                preview?.status === "available" && !!preview.candidate;
              const hasLead =
                entry.voiceCandidates.length > 0 || hasDesignAudio;
              const candidateCount =
                entry.voiceCandidates.length +
                designedCandidates.length +
                Number(hasDesignAudio);
              const hasDetails =
                candidateCount > 1 ||
                entry.voiceCandidates.some((item) => item.reason) ||
                entry.profile ||
                entry.design ||
                preview?.feedback;
              return (
                <section
                  key={targetKey(entry.target)}
                  data-slot="casting-target"
                  aria-label={name}
                  className="min-w-0 space-y-1 border-t border-border/70 pt-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <h4 className="min-w-0 flex-1 font-semibold wrap-anywhere">
                      {name}
                    </h4>
                    {hasDetails ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="group/casting-target text-xs text-muted-foreground"
                        aria-label={
                          open ? t`${name}，收起详情` : t`${name}，更多选项`
                        }
                        aria-expanded={open}
                        onClick={() => setExpanded(open ? null : entry.target)}
                      >
                        {open
                          ? t`收起`
                          : candidateCount > 1
                            ? t`${candidateCount} 个候选`
                            : t`更多`}
                        <ChevronDownIcon
                          data-icon="inline-end"
                          className="group-aria-expanded/casting-target:rotate-180"
                        />
                      </Button>
                    ) : null}
                  </div>
                  <CastingSuggestionPanel
                    projectId={context.projectId}
                    projectRevision={context.projectRevision ?? 0}
                    target={entry.target}
                    suggestion={suggestion}
                    binding={binding}
                    profile={profile}
                    models={models}
                    studio={studio}
                    disabled={disabled}
                    view={open ? "details" : "summary"}
                    sharedText={sharedText}
                    onAdopted={() => bindingOperations.reconcileAdoption()}
                  />
                  {entry.design && (open || !hasLead) && (
                    <CastingDesign
                      projectId={context.projectId}
                      scope={scope}
                      candidates={designedCandidates}
                      target={entry.target}
                      name={name}
                      draft={entry.design}
                      auditionText={
                        suggestion.audition?.kind === "available"
                          ? suggestion.audition.text
                          : undefined
                      }
                      studio={studio}
                      binding={binding}
                      disabled={disabled || suggestion.charactersStale}
                      generationBlocked={
                        !models || suggestion.audition?.kind === "unavailable"
                      }
                    />
                  )}
                </section>
              );
            })
          : null}
      </CardContent>
    </Card>
  );
}

// Only generated audio has approved words. The source paragraph can differ
// from what the user chose to record, including after editing one role.
function commonRecordingText(previews: SuggestionView_Serialize["previews"]) {
  const counts = new Map<string, number>();
  let common: string | null = null;
  let most = 1;
  for (const { status, text } of previews) {
    if (status !== "available" || !text) continue;
    const count = (counts.get(text) ?? 0) + 1;
    counts.set(text, count);
    if (count > most) {
      most = count;
      common = text;
    }
  }
  return common;
}

function targetKey(target: BindingTarget): string {
  return target.kind === "narrator"
    ? "narrator"
    : `character:${target.character_id}`;
}

function targetName(
  target: BindingTarget & { kind: "character" },
  context: DomainToolContextValue,
): string {
  return context.targetName?.(target) ?? target.character_id;
}

import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CastingBlindComparison } from "@/components/casting/blind-comparison";
import { InfoIcon } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { AuditionText } from "@/components/voices/audition-text";
import { InlineVoicePreview } from "@/components/voices/inline-voice-preview";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import {
  type BindingAdoptionSource,
  type BindingStateView_Serialize,
  type BindingTarget,
  commands,
  type DesignDraft,
  type ModelEntry,
  type ProfileView_Serialize,
  type SuggestionView_Serialize,
  type VoiceRef,
} from "@/lib/bindings";
import {
  isBoundCandidate,
  presetPlayable,
  sameTarget,
  sameVoice,
} from "@/lib/voice-audition";
import { useCastingAdoption } from "./use-casting-adoption";
import {
  CastingVoiceOption,
  CurrentBinding,
  PreviewStatusNote,
} from "./voice-option";

/**
 * Per-target casting suggestion comparison: the current binding and the
 * suggestion live in one view; adoption stays per item and explicit.
 */
export function CastingSuggestionPanel({
  projectId,
  projectRevision,
  target,
  suggestion,
  binding,
  profile,
  models,
  studio,
  disabled = false,
  view = "center",
  sharedText,
  onAdopted,
  onDesign,
}: {
  projectId: string;
  /** 工程修订：采用命令的期望修订。 */
  projectRevision: number;
  target: BindingTarget;
  suggestion: SuggestionView_Serialize;
  binding: BindingStateView_Serialize | null;
  profile: ProfileView_Serialize | null;
  models?: ModelEntry[];
  studio: VoiceStudio;
  disabled?: boolean;
  view?: "center" | "summary" | "details";
  sharedText?: string | null;
  onAdopted: () => Promise<void>;
  onDesign?: (target: BindingTarget, draft: DesignDraft) => void;
}) {
  const { t } = useLingui();
  const inline = view !== "center";
  const summary = view === "summary";
  const { run, pending, recovery, retry, savedWithoutBinding } =
    useCastingAdoption(projectId, suggestion.runId, target, onAdopted);
  const busy = pending || disabled || !!recovery;
  const [blind, setBlind] = useState(false);
  const preview = suggestion.previews?.find((item) =>
    sameTarget(item.target, target),
  );
  const designPreview = preview?.design ? preview : undefined;
  const passage = suggestion.audition;
  const unavailable = passage?.kind === "unavailable";
  const entry = suggestion.targets.find((item) =>
    sameTarget(item.target, target),
  );
  const comparable =
    entry?.voiceCandidates.filter(
      (candidate) =>
        models &&
        candidate.validity === "valid" &&
        (candidate.voice.kind === "library"
          ? models.some(
              (model) =>
                model.capabilities.reference_cloning &&
                model.resource === "Ready" &&
                model.available_devices.length > 0,
            )
          : presetPlayable(models, candidate.voice)),
    ) ?? [];
  const options = entry?.voiceCandidates ?? [];
  const hasDesignAudio =
    designPreview?.status === "available" && !!designPreview.candidate;
  // Keep a rendered recommendation in front even if the catalog order changes.
  const approved = preview?.status === "available" ? preview.voice : null;
  const first =
    (approved && options.find((item) => sameVoice(item.voice, approved))) ??
    options.find((item) => item.validity === "valid") ??
    options[0];
  function visibleOptions() {
    if (!inline || !first) return options;
    if (summary) return hasDesignAudio ? [] : [first];
    return [first, ...options.filter((item) => item !== first)];
  }
  const visible = visibleOptions();
  const missing = entry?.missingVoices ?? [];
  // A result may only have installable voices. Leave its first preview in reach.
  const installable = summary
    ? hasDesignAudio || first
      ? []
      : missing.slice(0, 1)
    : missing;
  const allowBlind =
    !summary && (inline ? comparable.length >= 2 : options.length > 0);

  function adopt(voice: VoiceRef, source: BindingAdoptionSource | null) {
    return run({
      kind: "binding",
      args: [
        projectId,
        suggestion.runId,
        target,
        voice,
        crypto.randomUUID(),
        projectRevision,
        binding?.revision ?? 0,
        source,
      ],
    });
  }
  const profileDetails = entry?.profile ? (
    <div className="flex flex-wrap items-start gap-2">
      <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
        {entry.profile}
        {profile?.text ? (
          <span className="block">
            <Trans>当前画像：{profile.text}</Trans>
          </span>
        ) : null}
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run({
            kind: "profile",
            args: [
              projectId,
              suggestion.runId,
              target,
              crypto.randomUUID(),
              projectRevision,
              profile?.revision ?? 0,
            ],
          })
        }
      >
        <Trans>采用画像</Trans>
      </Button>
    </div>
  ) : null;
  const designBound =
    binding?.voice?.kind === "library" &&
    binding.voice.id === designPreview?.candidate?.id;
  const retryDesign =
    recovery?.kind === "unknown" && recovery.request.kind === "design";
  const designAudio =
    designPreview?.status === "available" && designPreview.candidate ? (
      <section
        data-slot="casting-generated-preview"
        className={
          inline ? "space-y-1.5" : "space-y-1.5 border-t border-border/60 pt-2"
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
            {designPreview.candidate.name}
          </p>
          {retryDesign && (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() => void retry()}
            >
              <Trans>重试原操作</Trans>
            </Button>
          )}
          {!retryDesign && designBound && <CurrentBinding />}
          {!retryDesign && !designBound && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || suggestion.charactersStale}
              onClick={() =>
                void run({
                  kind: "design",
                  args: [
                    projectId,
                    suggestion.runId,
                    designPreview.id,
                    crypto.randomUUID(),
                    projectRevision,
                    binding?.revision ?? 0,
                  ],
                })
              }
            >
              <Trans>确认入库并绑定</Trans>
            </Button>
          )}
        </div>
        {!summary && designPreview.design?.prompt && (
          <p
            className="line-clamp-2 text-xs text-muted-foreground"
            title={designPreview.design.prompt}
          >
            {designPreview.design.prompt}
          </p>
        )}
        {designPreview.text && designPreview.text !== sharedText && (
          <AuditionText text={designPreview.text} />
        )}
        <InlineVoicePreview
          variant={inline ? "row" : "player"}
          label={t`试听设计候选`}
          name={designPreview.candidate.name}
          loadAudio={() =>
            commands.castingPreviewAudio(
              projectId,
              suggestion.runId,
              designPreview.id,
            )
          }
        />
      </section>
    ) : null;
  return (
    <div
      className={inline ? "flex min-w-0 flex-col gap-2" : "flex flex-col gap-3"}
    >
      {!inline && suggestion.charactersStale ? (
        <p className="text-xs text-warning-foreground">
          <Trans>角色身份在建议生成后有变化，采用前请核对。</Trans>
        </p>
      ) : null}
      {!inline && suggestion.catalogStale ? (
        <p className="text-xs text-warning-foreground">
          <Trans>生成建议后音色目录有变化，已标出失效的音色。</Trans>
        </p>
      ) : null}
      {!entry ? (
        <p className="flex items-start gap-1 text-xs text-muted-foreground">
          <InfoIcon className="mt-1 size-3.5 shrink-0" />
          <span>
            <Trans>本次建议未覆盖此目标，可能是生成后身份有变化。</Trans>
          </span>
        </p>
      ) : (
        <>
          {binding?.voice && binding.origin?.origin === "manual" ? (
            <p className="text-xs text-muted-foreground">
              <Trans>已人工绑定，不会自动更换。</Trans>
            </p>
          ) : null}
          {!inline && profileDetails}
          {!inline && unavailable && (
            <p role="alert" className="text-xs text-destructive">
              <Trans>无法读取可用于试听的原文。</Trans>
            </p>
          )}
          {inline && designAudio}
          {allowBlind && (
            <Button
              size="sm"
              variant="outline"
              className="w-fit"
              aria-expanded={blind}
              disabled={busy}
              onClick={() => setBlind(!blind)}
            >
              {blind ? <Trans>返回选角建议</Trans> : <Trans>双样本盲听</Trans>}
            </Button>
          )}
          {allowBlind && blind ? (
            <CastingBlindComparison
              key={JSON.stringify([projectId, suggestion.runId, target])}
              inline={inline}
              projectId={projectId}
              runId={suggestion.runId}
              passage={passage}
              target={target}
              voices={comparable.map((candidate) => candidate.voice)}
              adoptionDisabled={busy}
              onAdopt={adopt}
            />
          ) : (
            visible.length > 0 && (
              <ul className="flex min-w-0 flex-col gap-2 divide-y [&>li:not(:last-child)]:pb-2">
                {visible.map((candidate) => (
                  <CastingVoiceOption
                    key={voiceKey(candidate.voice)}
                    projectId={projectId}
                    runId={suggestion.runId}
                    scope={JSON.stringify([
                      "casting-suggestion",
                      projectId,
                      suggestion.runId,
                      target,
                      voiceKey(candidate.voice),
                    ])}
                    candidate={candidate}
                    preview={preview}
                    sharedText={sharedText}
                    bound={isBoundCandidate(binding, candidate)}
                    view={view}
                    disabled={busy}
                    models={models}
                    studio={studio}
                    passage={passage}
                    onAdopt={adopt}
                  />
                ))}
              </ul>
            )
          )}
          {!blind && installable.length > 0 && (
            <section
              aria-label={t`待安装的官方音色`}
              className={summary ? "space-y-1" : "space-y-2 border-t pt-2"}
            >
              <h4 className="text-xs font-medium">
                <Trans>待安装的官方音色</Trans>
              </h4>
              {installable.map((item) => (
                <div
                  key={item.id}
                  className="flex min-w-0 flex-wrap items-center gap-2"
                >
                  <div className="min-w-36 flex-1 text-sm wrap-anywhere">
                    {item.name}
                    <p className="text-xs text-muted-foreground">
                      {item.description} · {item.preview_model}
                    </p>
                  </div>
                  <InlineVoicePreview
                    variant="compact"
                    name={item.name}
                    label={t`试听「${item.name}」`}
                    loadAudio={() => commands.officialVoicePreview(item.id)}
                  />
                  <Link
                    className={buttonVariants({
                      size: "sm",
                      variant: "outline",
                    })}
                    to="/voices"
                    search={{ library: "official", officialId: item.id }}
                  >
                    <Trans>查看安装选项</Trans>
                  </Link>
                </div>
              ))}
            </section>
          )}
          {preview && (!inline || !preview.voice) && (
            <PreviewStatusNote preview={preview} />
          )}
          {!inline && designAudio}
          {view === "details" && profileDetails}
          {entry.design && onDesign ? (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              disabled={busy}
              onClick={() =>
                onDesign?.(target, entry.design ?? { engine: null, prompt: "" })
              }
            >
              <Trans>编辑设计草稿</Trans>
            </Button>
          ) : null}
        </>
      )}
      {savedWithoutBinding ? (
        <p role="alert" className="text-sm text-destructive">
          <Trans>音色已入库，绑定未保存。请核对当前绑定后再次确认。</Trans>
        </p>
      ) : null}
      {recovery && (
        <>
          <p role="alert" className="text-sm text-destructive">
            {recovery.kind === "read" && (
              <Trans>操作已保存，结果读取失败。</Trans>
            )}
            {recovery.kind === "unknown" && (
              <Trans>上次音色修改的结果尚未确认。重试会使用原操作身份。</Trans>
            )}
            {recovery.kind === "rejected" && (
              <Trans>操作未保存，请刷新后重试。已有结果保留。</Trans>
            )}
          </p>
          {!(retryDesign && designAudio) && (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              disabled={disabled}
              onClick={() => void retry()}
            >
              {recovery.kind === "unknown" ? (
                <Trans>重试原操作</Trans>
              ) : (
                <Trans>重新读取结果</Trans>
              )}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function voiceKey(voice: VoiceRef): string {
  return voice.kind === "library"
    ? voice.id
    : `${voice.backend}:${voice.model}:${voice.voice}`;
}

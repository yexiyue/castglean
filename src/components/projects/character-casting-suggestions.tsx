import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { CastingSuggestionPanel } from "@/components/casting/suggestion-panel";
import { Disclosure } from "@/components/disclosure";
import { ChevronRightIcon } from "@/components/icons";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type {
  BindingStateView_Serialize,
  BindingTarget,
  ModelEntry,
  ProfileView_Serialize,
  RejectedEntry_Serialize,
  SuggestionView_Serialize,
} from "@/lib/bindings";
import { cn } from "@/lib/utils";
import { isBoundCandidate, sameTarget } from "@/lib/voice-audition";
import { voiceRejectionMessage } from "@/lib/voice-messages";
import {
  characterSectionClassName,
  CharacterDetailSection as Section,
} from "./character-detail-section";

export function CharacterCastingSuggestions({
  projectId,
  projectRevision,
  target,
  suggestion,
  binding,
  profile,
  studio,
  models,
  busy,
  open,
  onOpenChange,
  onSaved,
  onDesign,
}: {
  projectId: string;
  projectRevision: number;
  target: BindingTarget;
  suggestion: SuggestionView_Serialize;
  binding: BindingStateView_Serialize | null;
  profile: ProfileView_Serialize | null;
  studio: VoiceStudio;
  models: ModelEntry[];
  busy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
  onDesign: (target: BindingTarget) => void;
}) {
  const { t } = useLingui();
  const voice = binding?.voice;
  const suggestionEntry = suggestion.targets.find((item) =>
    sameTarget(item.target, target),
  );
  const candidates = suggestionEntry?.voiceCandidates ?? [];
  const candidateCount = candidates.filter(
    (v) => v.validity === "valid",
  ).length;
  const boundInSuggestions = candidates.some((candidate) =>
    isBoundCandidate(binding, candidate),
  );
  const hasMissing = !!suggestionEntry?.missingVoices?.length;
  const hasSuggestionEntry = candidates.length > 0 || hasMissing;
  const suggestionContent = (
    <CastingSuggestionPanel
      projectId={projectId}
      projectRevision={projectRevision}
      target={target}
      suggestion={suggestion}
      binding={binding}
      profile={profile}
      models={models}
      studio={studio}
      disabled={busy}
      onAdopted={onSaved}
      onDesign={onDesign}
    />
  );

  return hasSuggestionEntry ? (
    voice ? (
      <Collapsible
        render={<section />}
        open={open}
        onOpenChange={onOpenChange}
        className={characterSectionClassName}
      >
        <h3 className="text-sm font-medium text-foreground">
          <CollapsibleTrigger className="group flex min-h-8 max-w-full items-center gap-2 rounded-sm text-start outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-90",
              )}
            />
            <span className="shrink-0 group-hover:underline">
              <Trans>选角建议</Trans>
            </span>
            <span className="text-xs font-normal text-muted-foreground">
              {candidateCount === 0 && hasMissing ? (
                <Trans>有待安装音色</Trans>
              ) : candidateCount === 0 ? (
                <Trans>需重新选声</Trans>
              ) : boundInSuggestions ? (
                <Trans>与当前绑定一致</Trans>
              ) : (
                <Plural
                  value={candidateCount}
                  one="候选 # 个"
                  other="候选 # 个"
                />
              )}
            </span>
          </CollapsibleTrigger>
        </h3>
        <CollapsibleContent className="min-w-0 overflow-hidden">
          {suggestionContent}
        </CollapsibleContent>
      </Collapsible>
    ) : (
      <Section title={t`选角建议`}>{suggestionContent}</Section>
    )
  ) : null;
}

export function RejectedCastingEntries({
  target,
  rejected,
}: {
  target: BindingTarget;
  rejected: RejectedEntry_Serialize[];
}) {
  const { t } = useLingui();
  // A key can now refer to a different recording. Never label past rejections
  // with the current library's name or display raw model-supplied keys.
  const groups = new Map<string, Set<string>>();
  let count = 0;
  for (const item of rejected) {
    if (item.target && !sameTarget(target, item.target)) continue;
    const keys = groups.get(item.reason) ?? new Set<string>();
    if (keys.has(item.voiceKey)) continue;
    keys.add(item.voiceKey);
    groups.set(item.reason, keys);
    count++;
  }
  if (!count) return null;
  return (
    <Disclosure
      className="py-2 text-xs text-muted-foreground"
      title={<Trans>已剔除条目（{count}）</Trans>}
    >
      {Array.from(groups, ([reason, keys]) => (
        <p key={reason} className="pt-1 wrap-anywhere">
          {t(voiceRejectionMessage(reason))}
          {keys.size > 1 && ` × ${keys.size}`}
        </p>
      ))}
    </Disclosure>
  );
}

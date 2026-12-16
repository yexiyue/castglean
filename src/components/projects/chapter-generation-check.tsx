import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import type {
  BindingTarget,
  ChapterAudioBlocker_Serialize as ChapterAudioBlocker,
} from "@/lib/bindings";

import { blockerRepair, chapterAudioModelList } from "@/lib/chapter-audio";

type Range = { start: number; end: number };

export function ChapterGenerationCheck({
  audio,
  onLocate,
  onRepairAttribution,
  onRepairGroupVoice,
  onLocateUnassigned,
  onFillUnassigned,
  renderVoice,
  onModels,
  onCast,
  onAnalyze,
  onUseCpu,
}: {
  audio: ChapterAudio;
  onLocate: (range: Range) => void;
  onRepairAttribution: (range: Range) => void;
  onRepairGroupVoice: (range: Range) => void;
  onLocateUnassigned: (range: Range) => void;
  onFillUnassigned: () => void;
  renderVoice: (target: BindingTarget, range: Range | null) => ReactNode;
  onModels: () => void;
  onCast: () => void;
  onAnalyze: () => void;
  onUseCpu: () => void;
}) {
  const { t } = useLingui();
  const [editing, setEditing] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const blockers = audio.blockers ?? [];
  const rowKey = ({ kind, characterId, segmentId }: ChapterAudioBlocker) =>
    `${kind}:${characterId ?? ""}:${segmentId ?? ""}`;
  const editingVisible = blockers.some(
    (blocker) => rowKey(blocker) === editing,
  );
  useEffect(() => {
    if (!editing || editingVisible || audio.preflight === "checking") return;
    setEditing(null);
    const nextAction = list.current?.querySelector<HTMLButtonElement>(
      "[data-repair-action]",
    );
    (nextAction ?? list.current)?.focus();
  }, [editing, editingVisible, audio.preflight]);
  const missing: ChapterAudioBlocker[] = [];
  const attribution: ChapterAudioBlocker[] = [];
  const other: ChapterAudioBlocker[] = [];
  for (const blocker of blockers) {
    if (blocker.kind === "missing_binding") missing.push(blocker);
    else if (blockerRepair(blocker.kind) === "attribution")
      attribution.push(blocker);
    else other.push(blocker);
  }
  const groups = [
    { title: t`缺少音色`, items: missing, count: missing.length },
    {
      title: t`待确认归属`,
      items: attribution,
      count: attribution.reduce((sum, item) => sum + item.count, 0),
    },
    { title: t`生成条件`, items: other, count: other.length },
  ];
  const required = audio.mode === "multi_role" ? other : blockers;
  return (
    <div
      ref={list}
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-y-auto outline-none"
    >
      {audio.mode === "multi_role" &&
        (missing.length > 0 || attribution.length > 0) && (
          <p className="px-5 pt-3 text-sm text-muted-foreground">
            <Trans>收听时会自动配音，未确定说话人的片段由旁白代读。</Trans>
          </p>
        )}
      <p role="status" className="sr-only">
        {audio.preflight === "blocked" && required.length > 0 && (
          <Plural
            value={required.length}
            one="剩余 # 项生成问题"
            other="剩余 # 项生成问题"
          />
        )}
      </p>
      {audio.preflight === "failed" && (
        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <p role="status" className="text-sm text-muted-foreground">
            <Trans>无法检查生成条件</Trans>
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void audio.check().catch(() => {})}
          >
            <Trans>重新检查</Trans>
          </Button>
        </div>
      )}
      {audio.preflight === "ready" && (
        <div className="space-y-1 px-5 py-4 text-sm text-muted-foreground">
          <p>
            <Trans>生成条件已满足。</Trans>
          </p>
          {!!audio.plan?.models.length && (
            <p className="wrap-anywhere">
              {chapterAudioModelList(audio.plan.models)}
            </p>
          )}
        </div>
      )}
      {audio.preflight === "checking" && (
        <p role="status" className="px-5 py-4 text-sm text-muted-foreground">
          <Trans>正在检查生成条件…</Trans>
        </p>
      )}
      {groups.map(({ title, items, count }) =>
        items.length > 0 ? (
          <section key={title} className="px-5 pt-4 pb-3">
            <h3 className="flex items-baseline gap-2 text-sm font-semibold">
              {title}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {count}
              </span>
            </h3>
            <ul className="mt-1 divide-y divide-border">
              {items.map((blocker) => {
                const { kind, range, characterId, groupId, line } = blocker;
                const name = blocker.characterName ?? characterId ?? t`旁白`;
                const repair = blockerRepair(kind);
                const detail =
                  repair === "analysis"
                    ? null
                    : kind === "resource_not_ready"
                      ? blocker.detail?.split("（", 1)[0]
                      : blocker.detail;
                const rowTitle: Record<ChapterAudioBlocker["kind"], string> = {
                  missing_binding: name,
                  unassigned_attribution: t`${blocker.count} 处原文未标注`,
                  unknown_attribution: t`${blocker.count} 处归属未知`,
                  ambiguous_attribution: t`${blocker.count} 处归属存在歧义`,
                  no_analysis: t`本章尚未分析`,
                  analysis_invalid: t`当前分析需要更新`,
                  voice_not_preset: t`${name} 需要改用预置音色`,
                  voice_missing: t`${name} 的音色不可用`,
                  resource_not_ready: characterId
                    ? t({
                        message: `${name} 的模型资源未就绪`,
                        comment:
                          "Name of the character whose speech synthesis model is unavailable.",
                      })
                    : t`模型资源未就绪`,
                  metal_unavailable: characterId
                    ? t({
                        message: `${name} 的模型无法使用 Metal`,
                        comment:
                          "Name of the character whose speech synthesis model cannot run on Metal.",
                      })
                    : t`当前模型无法使用 Metal`,
                };
                const location = t`第 ${line + 1} 行`;
                const repairAttribution = repair === "attribution";
                const configureNarrator =
                  repair === "voice" &&
                  audio.mode === "multi_role" &&
                  !characterId &&
                  !groupId;
                const editVoice =
                  repair === "voice" && !configureNarrator && !groupId;
                const key = rowKey(blocker);
                const expanded = editVoice && editing === key;
                const target: BindingTarget = characterId
                  ? { kind: "character", character_id: characterId }
                  : { kind: "narrator" };
                return (
                  <li key={key} className="py-2">
                    <div className="flex min-h-8 items-start justify-between gap-2">
                      <div className="min-w-0 self-center text-sm wrap-anywhere">
                        <p>{rowTitle[kind]}</p>
                        {detail && (
                          <p className="text-xs text-muted-foreground">
                            {detail}
                          </p>
                        )}
                        {range && !repairAttribution && (
                          <Button
                            variant="link"
                            size="xs"
                            className="px-0 text-muted-foreground"
                            aria-label={t`定位「${rowTitle[kind]}」· ${location}`}
                            onClick={() => onLocate(range)}
                          >
                            {location}
                          </Button>
                        )}
                        {range && repairAttribution && (
                          <p className="text-xs text-muted-foreground">
                            {location}
                          </p>
                        )}
                      </div>
                      {repair === "voice" && groupId && range && (
                        <Button
                          variant="outline"
                          size="sm"
                          data-repair-action
                          onClick={() => onRepairGroupVoice(range)}
                        >
                          <Trans>设置群体音色</Trans>
                        </Button>
                      )}
                      {editVoice && !expanded && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={t`为「${name}」选择音色`}
                          aria-haspopup="listbox"
                          data-repair-action
                          onClick={() => setEditing(key)}
                        >
                          <Trans>选择音色</Trans>
                        </Button>
                      )}
                      {range && repairAttribution && (
                        <Button
                          variant="outline"
                          size="sm"
                          data-repair-action
                          onClick={() =>
                            kind === "unassigned_attribution"
                              ? onLocateUnassigned(range)
                              : onRepairAttribution(range)
                          }
                        >
                          {kind === "unassigned_attribution"
                            ? t`定位原文`
                            : t`定位并修正`}
                        </Button>
                      )}
                      {kind === "unassigned_attribution" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={onFillUnassigned}
                        >
                          <Trans>将未标注段设为旁白</Trans>
                        </Button>
                      )}
                      {repair === "analysis" && (
                        <Button variant="outline" size="sm" onClick={onAnalyze}>
                          <Trans>分析本章角色</Trans>
                        </Button>
                      )}
                      {configureNarrator && (
                        <Button
                          variant="outline"
                          size="sm"
                          data-repair-action
                          onClick={onCast}
                        >
                          <Trans>工程角色</Trans>
                        </Button>
                      )}
                      {kind === "metal_unavailable" && (
                        <Button
                          variant="outline"
                          size="sm"
                          data-repair-action
                          onClick={onUseCpu}
                        >
                          <Trans>切换到 CPU</Trans>
                        </Button>
                      )}
                      {repair === "models" && (
                        <Link
                          to="/models"
                          className={buttonVariants({
                            variant: "outline",
                            size: "sm",
                          })}
                          onClick={(event) => {
                            if (
                              event.button === 0 &&
                              !event.metaKey &&
                              !event.ctrlKey &&
                              !event.shiftKey &&
                              !event.altKey
                            )
                              onModels();
                          }}
                        >
                          <Trans>模型中心</Trans>
                        </Link>
                      )}
                    </div>
                    {expanded && (
                      <div className="mt-2 space-y-2">
                        {renderVoice(target, range)}
                        {audio.mode === "multi_role" && (
                          <p className="text-xs text-muted-foreground">
                            <Trans>
                              此音色将用于该配音对象在整个工程中的后续生成。
                            </Trans>
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  );
}

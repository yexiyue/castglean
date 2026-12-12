import { Trans, useLingui } from "@lingui/react/macro";
import { useContext, useEffect, useState } from "react";
import { DomainToolContext } from "@/components/assistant-ui/tools/domain-tool-context";
import { AudioLinesIcon, PlayIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  type ChapterAudioStatusView_Serialize,
  commands,
  events,
} from "@/lib/bindings";
import { chapterAudioActive } from "@/lib/chapter-audio";

export function ChapterAudioResult({
  projectId,
  chapterId,
  runId,
}: {
  projectId: string;
  chapterId: string;
  runId: string;
}) {
  const { t } = useLingui();
  const play = useContext(DomainToolContext)?.playChapter;
  const [status, setStatus] = useState<ChapterAudioStatusView_Serialize | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const result = await commands.chapterAudioStatus(
          projectId,
          chapterId,
          "multi_role",
          runId,
          false,
        );
        if (active && request === sequence) {
          setStatus(result);
          setFailed(!result);
        }
      } catch {
        if (active && request === sequence) setFailed(true);
      }
    };
    const listener = events.chapterAudioUpdate.listen(({ payload }) => {
      if (payload.id === runId) void refresh();
    });
    void listener.then(refresh, refresh);
    return () => {
      active = false;
      void listener.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [projectId, chapterId, runId]);
  const first = status?.units.find((unit) => unit.status !== "empty");
  const run = status?.run;
  const statusBadge = failed
    ? { label: t`读取失败`, variant: "warning" as const }
    : !run
      ? null
      : chapterAudioActive(run.status)
        ? { label: t`生成中`, variant: "outline" as const }
        : run.status === "succeeded"
          ? { label: t`已就绪`, variant: "secondary" as const }
          : { label: t`未完成`, variant: "outline" as const, muted: true };
  const canPlay = !!(play && status && first?.mediaId && !failed);
  return (
    <Card size="sm" variant="muted">
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5 font-semibold">
          <AudioLinesIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <Trans>章节音频</Trans>
        </CardTitle>
        {statusBadge ? (
          <CardAction>
            <Badge
              variant={statusBadge.variant}
              className={
                statusBadge.muted ? "text-muted-foreground" : undefined
              }
            >
              {statusBadge.label}
            </Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <p role="status" className="text-xs text-muted-foreground tabular-nums">
          {failed ? (
            <Trans>无法读取章节音频</Trans>
          ) : !run ? (
            <Trans>读取章节音频…</Trans>
          ) : chapterAudioActive(run.status) ? (
            <Trans>
              正在生成多角色版 · {run.completedUnits}/{run.unitCount}
            </Trans>
          ) : run.status === "succeeded" ? (
            <Trans>本章多角色版已就绪</Trans>
          ) : (
            <Trans>章节音频未完成</Trans>
          )}
        </p>
      </CardContent>
      {canPlay && status && first && (
        <CardFooter className="justify-end border-border/50 bg-background/55 py-2">
          <Button size="sm" onClick={() => void play(first.index, status)}>
            <PlayIcon data-icon="inline-start" />
            <Trans>播放本章</Trans>
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

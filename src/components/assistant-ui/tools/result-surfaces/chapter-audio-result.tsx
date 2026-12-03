import { Trans } from "@lingui/react/macro";
import { useContext, useEffect, useState } from "react";
import { DomainToolContext } from "@/components/assistant-ui/tools/domain-tool-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  commands,
  events,
  type ChapterAudioStatusView_Serialize,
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
  return (
    <Card size="sm" variant="muted">
      <CardContent className="flex flex-wrap items-center gap-2">
        <span role="status" className="font-semibold">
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
        </span>
        {play && status && first?.mediaId && !failed && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void play(first.index, status)}
          >
            <Trans>播放本章</Trans>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

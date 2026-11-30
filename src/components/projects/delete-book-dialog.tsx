import { Trans, useLingui } from "@lingui/react/macro";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDesktopSession } from "@/lib/desktop-session";
import { useLocalProjects } from "@/lib/local-projects";
import { useChapterPlayback } from "./chapter-playback-provider";

export function DeleteBookDialog({
  book,
  onClose,
}: {
  book: { id: string; title: string };
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { removeProject } = useLocalProjects();
  const { closeTab, canCloseTab } = useDesktopSession();
  const { player } = useChapterPlayback();
  const navigate = useNavigate();
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    setBusy(true);
    try {
      if (!(await canCloseTab(book.id))) return;
      await removeProject(book.id);
      if (player.state.target?.projectId === book.id) player.stop();
      closeTab(book.id);
      if (location.pathname === "/project/" + book.id)
        await navigate({ to: "/", replace: true });
      onClose();
    } catch (cause) {
      setError(
        cause === "busy"
          ? t`请先结束这本小说的任务，再重试删除。`
          : t`删除失败，请重试。`,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogTitle>{t`删除《${book.title}》？`}</DialogTitle>
        <DialogDescription>
          <Trans>
            将删除这本书的章节、配音和制作记录。原始 TXT 和已导出的文件会保留。
          </Trans>
        </DialogDescription>
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} variant="outline" onClick={onClose}>
            <Trans>取消</Trans>
          </Button>
          <Button
            disabled={busy}
            variant="destructive"
            onClick={() => void confirm()}
          >
            <Trans>删除小说</Trans>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { Trans, useLingui } from "@lingui/react/macro";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/components/ui/toast";
import { useDesktopSession } from "@/lib/desktop-session";
import { focusNeighborAfterRemoval } from "@/lib/focus-neighbor";
import { useLocalProjects } from "@/lib/local-projects";
import { useChapterPlayback } from "./chapter-playback-provider";

export function DeleteBookDialog({
  book,
  opener,
  onClose,
}: {
  book: { id: string; title: string };
  opener: HTMLElement | null;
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
    const restoreFocus = focusNeighborAfterRemoval(
      opener,
      "[data-bookshelf-book]",
    );
    setBusy(true);
    setError("");
    try {
      if (!(await canCloseTab(book.id))) return;
      await removeProject(book.id);
      if (player.state.target?.projectId === book.id) player.stop();
      closeTab(book.id);
      const leftRoute = location.pathname === `/project/${book.id}`;
      if (leftRoute) await navigate({ to: "/", replace: true });
      // 这本书已从书架或工作台离开，删除结果由顶部短暂提示回执。
      toast.add({ type: "success", title: t`已删除《${book.title}》` });
      onClose();
      // 在书架上删除时触发按钮随书消失，把焦点交给相邻控件；离开路由时交给新页面。
      if (!leftRoute) restoreFocus();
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
    <AlertDialog
      open
      onOpenChange={(open) => {
        // 删除进行中忽略关闭请求，结果未知时不让弹窗消失。
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogContent
        finalFocus={() => (opener?.isConnected ? opener : true)}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {t`删除《${book.title}》？`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <Trans>
              将删除这本书的章节、配音和制作记录。原始 TXT
              和已导出的文件会保留。
            </Trans>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            <Trans>取消</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={() => void confirm()}
          >
            <Trans>删除小说</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

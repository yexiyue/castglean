import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef, useState } from "react";
import { isCancellation } from "@/lib/cancellation";
import { reportFrontendFault } from "@/lib/frontend-log";
import { desktop } from "@/lib/local-projects";

/**
 * 文件拖入窗口的接收态。仅桌面端、仅挂载期间监听 Tauri 拖放事件；
 * 注册失败（事件不可用）静默降级为按钮导入，不向用户暴露底层异常。
 * 返回是否正有文件悬停在窗口上；松开的路径交给 onDrop。
 */
export function useDragImport(
  onDrop: (paths: string[]) => void,
  category: "import_error" | "clone_error" | "support" = "import_error",
) {
  const [dragging, setDragging] = useState(false);
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  }, [onDrop]);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        const payload = event.payload;
        // The feedback dialog owns the drop while open. Never also import
        // the same files into a book or a voice behind it.
        if (category === "support") {
          if (
            payload.type === "leave" ||
            !document
              .elementFromPoint(
                payload.position.x / window.devicePixelRatio,
                payload.position.y / window.devicePixelRatio,
              )
              ?.closest("[data-support-composer]")
          ) {
            setDragging(false);
            return;
          }
        } else if (document.querySelector("[data-support-dialog]")) {
          setDragging(false);
          return;
        }
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
          return;
        }
        if (payload.type === "drop") onDropRef.current(payload.paths);
        setDragging(false);
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        if (!disposed && category !== "support" && !isCancellation(error))
          reportFrontendFault(category, error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [category]);
  return dragging;
}

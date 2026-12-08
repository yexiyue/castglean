import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { NovelImportPage } from "@/components/projects/novel-import-page";
import { type ImportRequest, useLocalProjects } from "@/lib/local-projects";

export const Route = createFileRoute("/import")({ component: ImportRoute });

function ImportRoute() {
  const { importRequest, setImportRequest } = useLocalProjects();
  // 入口请求只在进入页面时取一次：刷新或前进回到本地址时请求为空，按新导入呈现，
  // 不会再次弹出文件选择器。页面卸载后清掉请求，避免书架误判导入仍在进行。
  const [request] = useState<ImportRequest>(
    () => importRequest ?? { kind: "open" },
  );
  useEffect(() => () => setImportRequest(null), [setImportRequest]);
  return <NovelImportPage request={request} />;
}

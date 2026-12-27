import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { ExternalLinkIcon } from "@/components/icons";
import { TaskProgress } from "@/components/task-progress";
import { Button } from "@/components/ui/button";
import { commands } from "@/lib/bindings";
import {
  retryUpdates,
  updateIssue,
  useUpdate,
  useUpdateIssue,
} from "@/lib/desktop-updates";
import { formatBytes } from "@/lib/models";

function useBlockers(enabled: boolean, recheck: boolean) {
  const [blockers, set] = useState<string[] | null>(null);
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    if (!enabled) {
      set(null);
      return;
    }
    let stopped = false,
      reading = false;
    async function refresh() {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const context = await commands.windowCloseContext();
        if (!stopped) {
          if (recheck) updateIssue(null);
          set(
            context.active_tasks
              ? context.blockers?.length
                ? context.blockers
                : ["other"]
              : [],
          );
        }
      } catch {
        if (!stopped) set(["unknown"]);
      } finally {
        reading = false;
      }
    }
    retry.current = refresh;
    void refresh();
    const timer = setInterval(refresh, 2000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, recheck]);
  return { blockers, refresh: () => retry.current() };
}

export function DesktopUpdateSettings({
  active,
  version,
}: {
  active: boolean;
  version: string;
}) {
  const { t, i18n } = useLingui();
  const snap = useUpdate();
  const issue = useUpdateIssue();
  const phase = snap?.status;
  const offer = snap?.offer;
  const { blockers, refresh } = useBlockers(
    active && phase === "ready",
    issue === "tasks",
  );
  const [compact, setCompact] = useState("");
  const [expanded, setExpanded] = useState("");
  const [failedUrl, setFailedUrl] = useState("");
  const [running, setRunning] = useState(false);
  const current = t`当前版本 ${version}`;
  const next = offer?.version;
  const locale = i18n.locale;
  const details = locale === "en" ? offer?.en : offer?.zh;
  const url =
    offer?.release_url ??
    `https://github.com/yexiyue/castglean/releases/tag/v${version}`;
  const date = (at: number, time = false) =>
    new Intl.DateTimeFormat(
      locale,
      time
        ? { dateStyle: "short", timeStyle: "short" }
        : { dateStyle: "medium" },
    ).format(at * 1000);
  const paused =
    compact === next && !!next && ["available", "ready"].includes(phase ?? "");
  async function run(fn: () => Promise<unknown>) {
    updateIssue(null);
    setRunning(true);
    try {
      await fn();
    } catch {
      updateIssue("action");
    } finally {
      setRunning(false);
    }
  }
  if (!isTauri() || phase === "disabled")
    return <p className="text-sm text-muted-foreground">{current}</p>;
  const reasons: Record<string, string> = {
    chapter: t`正在生成章节音频`,
    export: t`正在导出音频`,
    model: t`正在准备模型`,
    runtime: t`正在准备运行库`,
    recording: t`正在录音`,
    voice: t`正在传输音色`,
    studio: t`正在处理音色`,
    assistant: t`助手正在处理任务`,
    other: t`后台任务尚未结束`,
  };
  const unknown = blockers?.[0] === "unknown" || issue === "tasks";
  const waiting = phase === "ready" && !!blockers?.length && !unknown;
  const problem = snap?.problem;
  const otherBlockers = (blockers?.length ?? 1) - 1;
  const primaryBlocker = reasons[blockers?.[0] ?? "other"] ?? reasons.other;
  const errors = {
    check: snap?.pending
      ? t`已下载，联网确认版本后即可安装。`
      : t`暂时无法检查更新，请检查网络后重试。`,
    download: t`下载中断，请检查网络后重试。`,
    storage: t`无法保存更新，请检查磁盘空间和写入权限。`,
    signature: t`更新文件未通过安全校验，已停止安装。`,
    install: t`安装未完成。请重试，或前往版本详情手动下载。`,
    busy: null,
    unknown: null,
  };
  const error =
    issue === "read"
      ? t`暂时无法读取更新状态。`
      : issue === "bookmark"
        ? t`无法保存收听位置，已停止安装。请重试。`
        : issue === "tasks" || unknown
          ? t`暂时无法确认能否安装，请重新检查。`
          : problem && errors[problem]
            ? errors[problem]
            : issue
              ? t`更新操作未完成，请重试。`
              : null;
  const title =
    phase === "current"
      ? t`已是最新版本`
      : phase === "checking" || (!phase && !issue)
        ? t`正在检查更新…`
        : phase === "ready"
          ? t`${next} 已下载`
          : phase === "installing"
            ? t`正在安装，即将重启…`
            : phase === "verifying"
              ? t`正在验证更新…`
              : phase === "downloading"
                ? t`正在下载 ${next}`
                : next
                  ? t`发现新版本 ${next}`
                  : t`应用更新`;
  function action() {
    if (issue === "read")
      return (
        <Button size="sm" variant="outline" onClick={retryUpdates}>
          <Trans>重新读取</Trans>
        </Button>
      );
    if (!snap) return null;
    const revision = snap.revision;
    if (paused)
      return (
        <Button size="sm" variant="outline" onClick={() => setCompact("")}>
          <Trans>查看更新</Trans>
        </Button>
      );
    if (phase === "downloading" && next)
      return (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void run(() => commands.desktopUpdateCancel(next))}
        >
          <Trans>取消下载</Trans>
        </Button>
      );
    if (phase === "ready" && unknown)
      return (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            updateIssue(null);
            refresh();
          }}
        >
          <Trans>重新检查</Trans>
        </Button>
      );
    if (phase === "ready")
      return (
        <Button
          key="install"
          disabled={running || !blockers || waiting}
          size="sm"
          onClick={() =>
            void run(() => commands.desktopUpdateRequestInstall(revision))
          }
        >
          {problem === "install" ? t`重试安装` : t`安装并重启`}
        </Button>
      );
    if (phase === "available" && problem !== "signature")
      return (
        <Button
          key="download"
          disabled={running}
          size="sm"
          onClick={() =>
            void run(() => commands.desktopUpdateDownload(revision))
          }
        >
          {problem ? t`重新下载` : t`下载更新`}
        </Button>
      );
    if (!["checking", "verifying", "installing"].includes(phase ?? ""))
      return (
        <Button
          size="sm"
          variant="outline"
          disabled={running}
          onClick={() => void run(commands.desktopUpdateCheck)}
        >
          {problem ? t`重新检查` : t`检查更新`}
        </Button>
      );
    return null;
  }
  return (
    <section className="flex min-w-0 flex-col gap-3 border-y py-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 role="status" className="font-medium wrap-anywhere">
            {title}
          </h3>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span>{current}</span>
            {offer?.published && <span>{date(offer.published)}</span>}
            {offer?.size && phase === "available" && (
              <span>{formatBytes(offer.size)}</span>
            )}
            {!offer && snap?.checked && (
              <span>
                <Trans>上次检查 {date(snap.checked, true)}</Trans>
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!paused &&
            !issue &&
            next &&
            (phase === "ready" || phase === "available") && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCompact(next);
                  void commands
                    .desktopUpdateIntent(next, "later")
                    .catch(() => {});
                }}
              >
                <Trans>稍后</Trans>
              </Button>
            )}
          {action()}
        </div>
      </div>
      {phase === "downloading" && (
        <TaskProgress
          unit="bytes"
          name={t`更新下载进度`}
          label={t`可在后台继续下载`}
          current={snap?.received}
          total={snap?.total}
        />
      )}
      {!paused && phase === "ready" && !unknown && (
        <p role="status" className="text-muted-foreground">
          {waiting && blockers
            ? otherBlockers
              ? t`${primaryBlocker}，还有 ${otherBlockers} 类任务，全部结束后即可安装。`
              : t`${primaryBlocker}，任务结束后即可安装。`
            : t`安装将重新启动拾角，也可以稍后安装。`}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className={
            snap?.pending ? "text-muted-foreground" : "text-destructive"
          }
        >
          {error}
        </p>
      )}
      {!paused &&
        offer &&
        (details ? (
          <>
            <ul className="list-disc space-y-1 pl-4 marker:text-muted-foreground">
              {details.items.map((item) => (
                <li key={item} className="wrap-anywhere">
                  {item}
                </li>
              ))}
            </ul>
            <p className="text-xs wrap-anywhere text-muted-foreground">
              {details.notice}
            </p>
          </>
        ) : (
          offer.notes && (
            <div className="max-w-prose">
              <p className="wrap-anywhere whitespace-pre-line">
                {locale === "en" && (
                  <>
                    <Trans>原文</Trans>{" "}
                  </>
                )}
                {offer.notes.length > 240 && expanded !== next
                  ? `${offer.notes.slice(0, 240)}…`
                  : offer.notes}
              </p>
              {offer.notes.length > 240 && (
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto px-0 text-xs"
                  aria-expanded={expanded === next}
                  onClick={() =>
                    setExpanded(expanded === next ? "" : offer.version)
                  }
                >
                  {expanded === next ? t`收起` : t`展开说明`}
                </Button>
              )}
            </div>
          )
        ))}
      {!paused && (
        <div className="flex flex-wrap items-center gap-x-4">
          <Button
            size="sm"
            variant="link"
            className="h-auto px-0 text-xs"
            onClick={() => {
              setFailedUrl("");
              void openUrl(url).catch(() => setFailedUrl(url));
            }}
          >
            <Trans>版本详情</Trans>
            <ExternalLinkIcon aria-hidden className="size-3" />
          </Button>
          {phase === "ready" && (
            <Button
              size="sm"
              variant="link"
              className="h-auto px-0 text-xs text-muted-foreground"
              onClick={() => void run(commands.desktopUpdateCheck)}
            >
              <Trans>检查更新</Trans>
            </Button>
          )}
          {failedUrl === url && (
            <p role="alert" className="text-xs wrap-anywhere select-all">
              <Trans>无法打开浏览器</Trans> {url}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

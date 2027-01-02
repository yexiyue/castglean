import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { ExternalLinkIcon } from "@/components/icons";
import { TaskProgress } from "@/components/task-progress";
import { Button } from "@/components/ui/button";
import { commands, type UpdateOffer_Serialize as Offer } from "@/lib/bindings";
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
  const [compact, setCompact] = useState("");
  const [failedUrl, setFailedUrl] = useState("");
  const [pending, setPending] = useState<number>();
  const current = t`当前版本 ${version}`;
  const next = offer?.version;
  const locale = i18n.locale;
  const url =
    offer?.release_url ??
    `https://github.com/yexiyue/taletwill/releases/tag/v${version}`;
  const date = (at: number, time = false) =>
    new Intl.DateTimeFormat(
      locale,
      time
        ? { dateStyle: "short", timeStyle: "short" }
        : { dateStyle: "medium" },
    ).format(at * 1000);
  const paused =
    compact === next && !!next && ["available", "ready"].includes(phase ?? "");
  const { blockers, refresh } = useBlockers(
    active && phase === "ready" && !paused,
    issue === "tasks",
  );
  // Download IPC remains pending while cancellation must stay available.
  const running = pending !== undefined && pending === snap?.revision;
  async function run(fn: () => Promise<unknown>) {
    if (running) return;
    const revision = snap?.revision;
    updateIssue(null);
    setPending(revision);
    try {
      await fn();
    } catch {
      updateIssue("action");
    } finally {
      setPending((active) => (active === revision ? undefined : active));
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
  const unknown =
    phase === "ready" && (blockers?.[0] === "unknown" || issue === "tasks");
  const waiting = phase === "ready" && !!blockers?.length && !unknown;
  const problem = snap?.problem;
  const otherBlockers = (blockers?.length ?? 1) - 1;
  const primaryBlocker = reasons[blockers?.[0] ?? "other"] ?? reasons.other;
  const errors = {
    check: snap?.pending
      ? t`发现更新缓存，请联网验证版本和签名。`
      : t`暂时无法检查更新，请检查网络后重试。`,
    download: t`下载中断，请检查网络后重试。`,
    storage: t`无法保存更新，请检查磁盘空间和写入权限。`,
    signature: t`更新文件未通过安全校验，已停止安装。`,
    install: t`安装未完成。请重试，或前往版本详情手动下载。`,
    busy: null,
    unknown: null,
  };
  function errorMessage() {
    if (issue === "read") return t`暂时无法读取更新状态。`;
    if (issue === "bookmark") return t`无法保存收听位置，已停止安装。请重试。`;
    if (unknown) return t`暂时无法确认能否安装，请重新检查。`;
    if (problem && errors[problem]) return errors[problem];
    return issue ? t`更新操作未完成，请重试。` : null;
  }
  const error = errorMessage();
  function heading() {
    if (!phase && !issue) return t`正在检查更新…`;
    switch (phase) {
      case "current":
        return t`已是最新版本`;
      case "checking":
        return t`正在检查更新…`;
      case "ready":
        return t`${next} 已下载`;
      case "installing":
        return t`正在安装，即将重启…`;
      case "verifying":
        return t`正在验证更新…`;
      case "downloading":
        return t`正在下载 ${next}`;
      case "available":
        return t`发现新版本 ${next}`;
      default:
        return t`应用更新`;
    }
  }
  function action() {
    if (issue === "read") return { label: t`重新读取`, click: retryUpdates };
    if (!snap) return null;
    const { revision } = snap;
    if (paused) return { label: t`查看更新`, click: () => setCompact("") };
    if (unknown)
      return {
        label: t`重新检查`,
        click: () => {
          updateIssue(null);
          refresh();
        },
      };
    switch (phase) {
      case "downloading":
        return {
          label: t`取消下载`,
          click: () => run(() => commands.desktopUpdateCancel(revision)),
        };
      case "ready":
        return {
          label: problem === "install" ? t`重试安装` : t`安装并重启`,
          primary: true,
          disabled: !blockers || waiting,
          click: () =>
            run(() => commands.desktopUpdateRequestInstall(revision)),
        };
      case "available":
        if (problem !== "signature")
          return {
            label: problem ? t`重新下载` : t`下载更新`,
            primary: true,
            click: () => run(() => commands.desktopUpdateDownload(revision)),
          };
        break;
      case "checking":
      case "installing":
      case "verifying":
        return null;
    }
    return {
      label: problem ? t`重新检查` : t`检查更新`,
      click: () => run(commands.desktopUpdateCheck),
    };
  }
  const control = action();
  return (
    <section className="flex min-w-0 flex-col gap-3 border-y py-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 role="status" className="font-medium wrap-anywhere">
            {heading()}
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
            issue !== "read" &&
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
          {control && (
            <Button
              key={phase}
              size="sm"
              variant={control.primary ? "default" : "outline"}
              disabled={running || control.disabled}
              onClick={control.click}
            >
              {control.label}
            </Button>
          )}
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
      {!paused && phase === "ready" && !error && blockers && (
        <p role="status" className="text-muted-foreground">
          {waiting
            ? otherBlockers
              ? t`${primaryBlocker}，还有 ${otherBlockers} 类任务，全部结束后即可安装。`
              : t`${primaryBlocker}，任务结束后即可安装。`
            : t`安装后将重启 TaleTwill，你也可以稍后安装。`}
        </p>
      )}
      {!paused && error && (
        <p
          role="alert"
          className={
            snap?.pending ? "text-muted-foreground" : "text-destructive"
          }
        >
          {error}
        </p>
      )}
      {!paused && offer && <UpdateNotes key={offer.version} offer={offer} />}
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
          {phase === "ready" && !unknown && !issue && (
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

function UpdateNotes({ offer }: { offer: Offer }) {
  const { t, i18n } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const details = i18n.locale === "en" ? offer.en : offer.zh;
  if (details)
    return (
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
    );
  const notes = offer.notes;
  if (!notes) return null;
  const long = notes.length > 240;
  return (
    <div className="max-w-prose">
      <p className="wrap-anywhere whitespace-pre-line">
        {i18n.locale === "en" && (
          <>
            <Trans>原文</Trans>{" "}
          </>
        )}
        {long && !expanded ? `${notes.slice(0, 240)}…` : notes}
      </p>
      {long && (
        <Button
          size="sm"
          variant="link"
          className="h-auto px-0 text-xs"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t`收起` : t`展开说明`}
        </Button>
      )}
    </div>
  );
}

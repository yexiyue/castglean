import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useState } from "react";
import { HardDriveIcon } from "@/components/icons";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { commands } from "@/lib/bindings";
import { cleanIdleRecordings } from "@/lib/chapter-playback";
import { formatBytes } from "@/lib/models";
import { captureAnalyticsEvent } from "@/lib/telemetry";

type Props = { projectId: string; activeRunId?: string; onChanged: () => void };
type Scope = Parameters<typeof commands.listeningStoragePreview>[1];
type Preview = Awaited<ReturnType<typeof commands.listeningStoragePreview>>;

export function ListeningStorage({ projectId, activeRunId, onChanged }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button size="sm" variant="ghost" className="w-full justify-start" />
        }
      >
        <HardDriveIcon />
        <Trans>管理录音空间</Trans>
      </DialogTrigger>
      <DialogContent scrollable="standard" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            <Trans>管理录音空间</Trans>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <Trans>查看本书录音占用，选择要清理的版本。</Trans>
          </DialogDescription>
        </DialogHeader>
        {open &&
          (isTauri() ? (
            <StorageOptions
              key={projectId}
              projectId={projectId}
              activeRunId={activeRunId}
              onChanged={onChanged}
              busy={busy}
              setBusy={setBusy}
            />
          ) : (
            <DialogBody>
              <Trans>请在桌面应用中管理录音。</Trans>
            </DialogBody>
          ))}
      </DialogContent>
    </Dialog>
  );
}

function StorageOptions({
  projectId,
  activeRunId,
  onChanged,
  busy,
  setBusy,
}: Props & { busy: boolean; setBusy: (value: boolean) => void }) {
  const { t } = useLingui();
  const id = useId();
  const [scope, setScope] = useState<Scope>("finished");
  const [raw, setRaw] = useState("3");
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; view: Preview | null }>();
  const [confirm, setConfirm] = useState<Preview>();
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<{
    versions: number;
    failed: number;
  }>();
  const keep = Number(raw);
  const valid = /^\d+$/.test(raw) && keep <= 4294967295;
  const key = JSON.stringify([projectId, scope, keep, activeRunId, revision]);
  const current = valid && result?.key === key ? result : undefined;
  const view = current?.view;

  useEffect(() => {
    if (!valid || busy) return;
    let live = true;
    const timer = setTimeout(() => {
      void commands
        .listeningStoragePreview(projectId, scope, keep, activeRunId ?? null)
        .then(
          (view) => {
            if (live) setResult({ key, view });
          },
          () => {
            if (live) setResult({ key, view: null });
          },
        );
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [projectId, scope, keep, valid, key, activeRunId, busy]);

  function refresh() {
    setRevision((v) => v + 1);
    setConfirm(undefined);
    setError("");
  }

  async function clean(plan: Preview) {
    if (busy || error || plan.previewId !== view?.previewId) return;
    setBusy(true);
    setOutcome(undefined);
    try {
      const failed = await cleanIdleRecordings(activeRunId, () =>
        commands.listeningStorageClean(
          projectId,
          plan.previewId,
          activeRunId ?? null,
        ),
      );
      captureAnalyticsEvent("listening_cleanup", {
        scope,
        outcome: failed ? "partial" : "success",
      });
      setOutcome({ versions: plan.versions, failed });
      refresh();
    } catch (cause) {
      captureAnalyticsEvent("listening_cleanup", { scope, outcome: "failed" });
      setError(
        cause === "busy"
          ? t`请先结束本书的生成或导出任务。`
          : cause === "conflict"
            ? t`录音或收听状态已变化，请重新预览。`
            : t`无法确认清理结果，请检查文件权限并重新预览。`,
      );
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  return (
    <>
      <DialogBody className="flex flex-col gap-4">
        <div className="flex items-baseline justify-between gap-3 font-medium">
          <Trans>本书录音</Trans>
          <span className="tabular-nums">{formatBytes(view?.totalBytes)}</span>
        </div>
        <SegmentedControl<Scope>
          fullWidth
          aria-label={t`清理范围`}
          value={scope}
          options={[
            { value: "finished", label: t`已听完的章节` },
            { value: "unused", label: t`未采用的版本` },
          ]}
          onValueChange={setScope}
        />
        <Field data-invalid={!valid || undefined}>
          <div className="flex items-center justify-between gap-3">
            <FieldLabel htmlFor={id}>
              <Trans>保留最近收听的章数</Trans>
            </FieldLabel>
            <Input
              id={id}
              className="w-20 text-right tabular-nums"
              inputMode="numeric"
              value={raw}
              onChange={(event) =>
                setRaw(event.target.value.normalize("NFKC").trim())
              }
              aria-invalid={!valid}
              aria-describedby={!valid ? `${id}-error` : undefined}
            />
          </div>
          {!valid && (
            <FieldError id={`${id}-error`}>
              <Trans>请输入有效章数，不保留可填 0。</Trans>
            </FieldError>
          )}
        </Field>
        <div className="space-y-2 border-t pt-3">
          {valid &&
            (!current ? (
              <p role="status">
                <Trans>正在统计录音…</Trans>
              </p>
            ) : !view ? (
              <p role="alert" className="text-destructive">
                <Trans>读取录音失败，请重试。</Trans>
              </p>
            ) : view.busy ? (
              <p role="status">
                <Trans>本书正在生成或导出，请在任务结束后刷新。</Trans>
              </p>
            ) : !view.versions ? (
              <p role="status">
                <Trans>当前范围没有可清理的录音。</Trans>
              </p>
            ) : (
              <>
                <p role="status" className="font-medium tabular-nums">
                  {t`${view.chapters.length} 章，${view.versions} 个版本，预计释放 ${formatBytes(view.selectedBytes)}`}
                </p>
                <ul className="max-h-36 divide-y overflow-y-auto overscroll-contain">
                  {view.chapters.map(({ title, chapterId }) => (
                    <li className="py-1 wrap-anywhere" key={chapterId}>
                      {title}
                    </li>
                  ))}
                </ul>
              </>
            ))}
          <p className="text-sm text-muted-foreground">
            <Trans>在用、共享和手动调整过的录音会保留。</Trans>
          </p>
          {!!view?.unavailable && (
            <p className="text-sm text-muted-foreground">{t`有 ${view.unavailable} 个版本无法独立核实，已跳过。占用按可读取的文件统计。`}</p>
          )}
          {outcome &&
            (outcome.failed ? (
              <p
                role="alert"
                className="text-destructive"
              >{t`已移除录音记录，但有 ${outcome.failed} 个版本的文件未完全清除。`}</p>
            ) : (
              <p role="status">{t`已清理 ${outcome.versions} 个录音版本。`}</p>
            ))}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" disabled={busy || !valid} onClick={refresh}>
          <Trans>刷新</Trans>
        </Button>
        <Button
          disabled={!view?.versions || busy}
          onClick={() => setConfirm(view ?? undefined)}
        >
          <Trans>清理录音…</Trans>
        </Button>
      </DialogFooter>
      {confirm && (
        <AlertDialog
          open
          onOpenChange={(next) => {
            if (!next && !busy) {
              if (error) refresh();
              else setConfirm(undefined);
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`清理 ${confirm.versions} 个录音版本？`}</AlertDialogTitle>
              <AlertDialogDescription>
                {scope === "finished"
                  ? t`将永久删除预览中已听完章节的录音，包括已采用的版本。再次收听需要重新生成。`
                  : t`将永久删除预览中未采用的录音，无法再切换到这些版本。`}{" "}
                <Trans>原文、收听记录和已导出的文件会保留。</Trans>
              </AlertDialogDescription>
            </AlertDialogHeader>
            {(error || (!busy && confirm.previewId !== view?.previewId)) && (
              <p role="alert" className="text-destructive">
                {error || t`播放目标已变化，请重新预览。`}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>
                <Trans>取消</Trans>
              </AlertDialogCancel>
              {error || (!busy && confirm.previewId !== view?.previewId) ? (
                <Button onClick={refresh}>
                  <Trans>重新预览</Trans>
                </Button>
              ) : (
                <AlertDialogAction
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void clean(confirm)}
                >
                  {busy ? t`正在清理…` : t`永久删除`}
                </AlertDialogAction>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

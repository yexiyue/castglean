import { Plural, Trans, useLingui } from "@lingui/react/macro";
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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import { CloneAudition } from "./clone-audition";
import { CloneDescription } from "./clone-description";
import {
  canSave,
  reviewed,
  savedVoiceId,
  skipDuplicate,
  validLabel,
  validText,
} from "./listen-batch";
import type { ListenHandoff } from "./use-listen-handoff";

export function ListenSave({
  initialModel,
  handoff,
  studio,
  pending,
  onBusy,
}: {
  initialModel?: string;
  handoff: ListenHandoff;
  studio: VoiceStudio;
  pending: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const { session } = handoff;
  const batch = session.batch;
  const [confirm, setConfirm] = useState<"discard" | "selection" | null>(null);

  if (!batch || session.remote) return null;
  const { plan } = batch;
  const busy = !!plan?.busy || session.closing || pending;
  const complete = savedVoiceId(batch);
  const count = batch.rows.filter((row) => row.include).length;
  const nameValid = validText(batch.name, 256);
  const active = batch.rows.find((row) => row.clip.id === batch.active);
  function save() {
    setConfirm(null);
    void handoff.save();
  }
  function close() {
    setConfirm(null);
    void handoff.close().then(() => studio.retryLoad());
  }
  const saved = plan?.items.filter((item) => item.saved).length ?? 0;
  return (
    <section className="grid min-w-0 gap-3 text-sm">
      <h2 className="flex min-h-8 items-center text-sm font-semibold">
        <Trans>试听与保存</Trans>
      </h2>
      {!plan && (
        <>
          <FieldLabel className="grid w-full">
            <Trans>音色名称</Trans>
            <Input
              aria-invalid={!nameValid}
              value={batch.name}
              onChange={(e) => {
                batch.name = e.target.value;
                session.changed();
              }}
            />
          </FieldLabel>
          {!nameValid && (
            <p role="alert" className="text-xs text-destructive">
              <Trans>请输入名称，最多 256 字节。</Trans>
            </p>
          )}
          <CloneDescription
            batch={batch}
            disabled={busy}
            onChange={session.changed}
          />
          {active && reviewed(active.clip) && (
            <CloneAudition
              initialModel={initialModel}
              row={active}
              disabled={busy}
              onBusy={onBusy}
              onChange={session.changed}
            />
          )}
          {batch.rows.length === 1 && !count && (
            <p className="text-xs text-muted-foreground">
              <Trans>核对逐字稿并确认使用权后即可保存，无需先试听。</Trans>
            </p>
          )}
          {batch.rows.length > 1 && (
            <div className="min-w-0">
              <p
                role="status"
                className="flex items-center justify-between text-sm font-medium"
              >
                <Trans>参考录音</Trans>
                <span className="text-xs text-muted-foreground tabular-nums">
                  <Plural value={count} one="已选 # 个" other="已选 # 个" />
                </span>
              </p>
              <ul className="divide-y">
                {batch.rows.map((row, i) => {
                  if (!row.include) return null;
                  const { clip } = row;
                  const primary = batch.primary === clip.id;
                  const title = t`第 ${i + 1} 段`;
                  const invalid = !primary && !validLabel(row.label);
                  return (
                    <li key={clip.id} className="grid min-w-0 gap-2 py-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="shrink-0">{title}</span>
                        <span className="flex-1 truncate text-xs text-muted-foreground">
                          {clip.transcript}
                        </span>
                        {primary ? (
                          <span className="text-xs font-medium">
                            <Trans>默认参考</Trans>
                          </span>
                        ) : (
                          <Button
                            size="xs"
                            type="button"
                            variant="outline"
                            aria-label={t`将第 ${i + 1} 段设为默认参考`}
                            disabled={pending}
                            onClick={() => {
                              batch.primary = clip.id;
                              session.changed();
                            }}
                          >
                            <Trans>设为默认</Trans>
                          </Button>
                        )}
                      </div>
                      {!primary && (
                        <Input
                          aria-label={t`第 ${i + 1} 段版本名称`}
                          value={row.label}
                          aria-invalid={invalid}
                          onChange={(e) => {
                            row.label = e.target.value;
                            session.changed();
                          }}
                        />
                      )}
                      {invalid && (
                        <p role="alert" className="text-xs text-destructive">
                          <Trans>请使用 1 至 60 个字符作为版本名称。</Trans>
                        </p>
                      )}
                      {clip.played && !row.previewStale && (
                        <FieldLabel className="text-xs">
                          <Checkbox
                            checked={!!row.approve}
                            disabled={pending}
                            onCheckedChange={(value) => {
                              row.approve = value;
                              session.changed();
                            }}
                          />
                          {title} · <Trans>确认听感</Trans>
                        </FieldLabel>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!count && (
                <p className="pt-1 text-xs text-muted-foreground">
                  <Trans>
                    勾选至少一段已核对的录音。第一段选中的录音会成为默认参考，之后可以更改。
                  </Trans>
                </p>
              )}
              {count > 0 && !batch.primary && (
                <p role="status">
                  <Trans>请指定默认参考。</Trans>
                </p>
              )}
            </div>
          )}
        </>
      )}
      {plan && !complete && (
        <p role="status">
          <Trans>
            已保存 {saved} / {plan.items.filter((item) => !item.skipped).length}{" "}
            段
          </Trans>
        </p>
      )}
      {plan?.failed && (
        <p role="alert" className="text-destructive">
          {plan.failed === "duplicate"
            ? t`已有相同录音和逐字稿，请核对已保存的版本。`
            : plan.failed === "conflict"
              ? t`参考版本已改变。请重新读取并核对后重试。`
              : plan.failed === "capacity"
                ? t`候选已满，请先移除不需要的候选再重试。`
                : t`未能确认保存结果。重试会核对回执，已保存的录音不会重复添加。`}
        </p>
      )}
      {plan?.conflictSet && (
        <p className="wrap-anywhere">
          <Trans>当前参考版本</Trans> ·{" "}
          {plan.conflictSet.versions.map((v) => v.label).join(" / ")}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-card py-3 lg:sticky lg:bottom-0">
        {!complete && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirm("discard")}
          >
            <Trans>放弃本次创建</Trans>
          </Button>
        )}
        <Button
          type="button"
          disabled={busy || (!complete && !canSave(batch))}
          onClick={() => {
            if (!plan && count < batch.rows.length)
              return setConfirm("selection");
            if (plan?.failed === "duplicate") skipDuplicate(batch);
            save();
          }}
        >
          {complete
            ? t`打开已保存的音色`
            : plan?.busy
              ? t`正在保存…`
              : plan?.failed === "duplicate"
                ? t`跳过重复录音并继续`
                : plan?.conflictSet
                  ? t`确认当前版本并继续添加`
                  : plan
                    ? t`重试未保存的录音`
                    : t`保存到音色库`}
        </Button>
      </div>
      <AlertDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "selection"
                ? t`仅保存已选片段？`
                : t`放弃本次创建？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "selection" ? (
                <Plural
                  value={batch.rows.length - count}
                  one="还有 # 段录音未选中。保存后将清除未选录音和临时试听。"
                  other="还有 # 段录音未选中。保存后将清除未选录音和临时试听。"
                />
              ) : (
                <Trans>
                  未保存的参考音频和试听将被清除，已保存的版本会保留。
                </Trans>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Trans>取消</Trans>
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              variant={confirm === "selection" ? "default" : "destructive"}
              onClick={confirm === "selection" ? save : close}
            >
              {confirm === "selection" ? t`仅保存已选片段` : t`确认清除草稿`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

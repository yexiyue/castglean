import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { commands, type ModelRemoval } from "@/lib/bindings";
import { formatBytes, type ModelEntry, modelId, variantOf } from "@/lib/models";

export function ModelRemovalAction({
  entry,
  busy,
  refresh,
}: {
  entry: ModelEntry;
  busy: boolean;
  refresh: () => Promise<void>;
}) {
  const { t } = useLingui();
  const [plan, setPlan] = useState<ModelRemoval | null>(null);
  const [checked, setChecked] = useState(false);
  const [phase, setPhase] = useState<"planning" | "removing" | null>(null);
  const pending = phase !== null;
  const [issue, setIssue] = useState<string | null>(null);
  const consentId = useId();
  const lock = useRef(false);
  const { backend, model, name, resource } = entry;
  const desktop = isTauri();
  const missing =
    desktop &&
    phase !== "removing" &&
    typeof resource !== "string" &&
    resource.Missing
      ? resource
      : null;
  const [residue, setResidue] = useState<typeof missing>(null);
  useEffect(() => {
    if (!missing) return;
    let active = true;
    void commands.hasModelResidue(backend, model).then(
      (found) => {
        if (active) setResidue(found ? missing : null);
      },
      () => {
        if (active) setResidue(null);
      },
    );
    return () => {
      active = false;
    };
  }, [backend, model, missing]);
  const eligible =
    ["Ready", "Partial", "Failed"].includes(variantOf(resource)) ||
    (typeof resource !== "string" && !!resource.Interrupted) ||
    (missing !== null && residue === missing);
  if (!desktop || (!eligible && !plan && !issue && !pending)) return null;

  function explain(error: unknown) {
    switch (error) {
      case "Busy":
        return t`模型正在使用或有未结束的任务。请先完成或取消任务。`;
      case "Unsafe":
        return t`无法确认这些文件可以安全删除。请检查模型缓存目录。`;
      case "Changed":
        return t`模型文件已变化。请重新查看删除范围。`;
      default:
        return t`无法删除模型文件。请检查目录权限后重试。`;
    }
  }

  async function request(execute: boolean) {
    if (lock.current || busy || !eligible || (execute && (!plan || !checked)))
      return;
    lock.current = true;
    setPhase(execute ? "removing" : "planning");
    setIssue(null);
    if (!execute) setChecked(false);
    try {
      const result =
        execute && plan
          ? await commands.removeModel(backend, model, plan.token)
          : await commands.planModelRemoval(backend, model);
      if (!execute) {
        setPlan(result);
      } else {
        setPlan(null);
        const size = formatBytes(result.bytes);
        if (result.remaining == null) {
          setIssue(explain("Failed"));
        } else if (result.remaining > 0) {
          const remaining = formatBytes(result.remaining);
          setIssue(
            t`已删除 ${size}，还有 ${remaining} 未删除。请重新查看删除范围后重试。`,
          );
        } else {
          toast.add({ type: "success", title: t`已从 ${name} 删除 ${size}` });
        }
      }
    } catch (error) {
      setPlan(null);
      setIssue(explain(error));
    } finally {
      if (execute) {
        setResidue(null);
        await refresh();
      }
      lock.current = false;
      setPhase(null);
    }
  }

  return (
    <>
      <Button
        className="mr-auto text-destructive"
        variant="ghost"
        disabled={busy || pending || !eligible}
        onClick={() => void request(false)}
      >
        {phase === "planning" ? t`正在检查…` : t`删除模型`}
      </Button>
      <Dialog
        open={!!plan || !!issue}
        onOpenChange={(open) => {
          if (!open && !lock.current) {
            setPlan(null);
            setIssue(null);
            setChecked(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">
              <Trans>删除模型「{name}」？</Trans>
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="gap-3 text-sm">
            {issue && (
              <p role="alert" className="text-destructive">
                {issue}
              </p>
            )}
            {plan && (
              <>
                <p>
                  <Trans>预计释放 {formatBytes(plan.bytes)}</Trans>
                </p>
                <p
                  className="font-mono text-xs wrap-anywhere text-muted-foreground"
                  dir="ltr"
                >
                  <code className="block text-foreground">
                    {modelId(entry)}
                  </code>
                  <span className="block">{plan.path}</span>
                </p>
                <p>
                  <Trans>
                    再次使用时需要重新下载。工程、音色和已生成的音频会保留。
                  </Trans>
                </p>
                {plan.alias && (
                  <p className="font-medium wrap-anywhere">
                    <Trans>
                      {plan.alias} 共用这些文件，再次使用时也需要重新下载。
                    </Trans>
                  </p>
                )}
                <p>
                  <Trans>
                    其他应用也可能使用此 Hugging Face 缓存。CastGlean
                    无法检测它们是否正在使用这些文件。
                  </Trans>
                </p>
                <FieldLabel
                  htmlFor={consentId}
                  className="items-start font-normal"
                >
                  <Checkbox
                    id={consentId}
                    className="mt-0.5"
                    checked={checked}
                    disabled={pending}
                    onCheckedChange={setChecked}
                  />
                  <Trans>我已确认其他应用没有在使用这些文件</Trans>
                </FieldLabel>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                setPlan(null);
                setIssue(null);
              }}
            >
              <Trans>取消</Trans>
            </Button>
            {plan ? (
              <Button
                variant="destructive"
                disabled={!checked || busy || pending || !eligible}
                onClick={() => void request(true)}
              >
                {pending ? t`正在删除…` : t`确认删除`}
              </Button>
            ) : (
              <Button
                disabled={pending || busy || !eligible}
                onClick={() => void request(false)}
              >
                <Trans>重新检查</Trans>
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

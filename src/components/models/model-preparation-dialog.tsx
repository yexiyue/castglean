import { Trans, useLingui } from "@lingui/react/macro";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DownloadIcon } from "@/components/icons";
import { OpenModelCacheButton } from "@/components/models/open-model-cache-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { commands, type ModelPreparationPlan } from "@/lib/bindings";
import { useDesktopSession } from "@/lib/desktop-session";
import { formatBytes, type ModelEntry, modelId } from "@/lib/models";

type Target = Pick<ModelEntry, "backend" | "model" | "name">;
type StartedOutcome = "Started" | "AlreadyPreparing" | "AlreadyReady";

type Props = {
  model: Target;
  listen?: "multi_role" | "narrator";
  onClose: () => void;
  onStarted: (outcome: StartedOutcome) => void;
};

/** Each opening owns exactly one plan. Discard a late reply when its caller has moved on. */
export function ModelPreparationDialog({
  model,
  listen,
  onClose,
  onStarted,
}: Props) {
  return (
    <Preparation
      key={modelId(model)}
      model={model}
      listen={listen}
      onClose={onClose}
      onStarted={onStarted}
    />
  );
}

function Preparation({ model, listen, onClose, onStarted }: Props) {
  const { t } = useLingui();
  const { openSettings } = useDesktopSession();
  const { backend, model: id, name } = model;
  // A rerun of the effect (e.g. StrictMode) must reuse the same host snapshot.
  const snapshot = useRef<Promise<ModelPreparationPlan> | null>(null);
  const [plan, setPlan] = useState<ModelPreparationPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const readPlan = useCallback(
    async (changed: boolean) => {
      setError(null);
      setPlan(null);
      snapshot.current ??= commands.modelPreparationPlan(backend, id || null);
      const pending = snapshot.current;
      try {
        const next = await pending;
        if (!active.current || snapshot.current !== pending) return;
        if (backend === "dialogue" && !next.weights) {
          setError(t`无法读取下载计划，请重试。`);
          return;
        }
        setPlan(next);
        if (changed)
          setError(t`资源计划已变化，请查看更新后的需求并重新确认。`);
      } catch {
        if (active.current && snapshot.current === pending)
          setError(t`无法读取下载计划，请重试。`);
      }
    },
    [backend, id, t],
  );

  useEffect(() => {
    void readPlan(false);
  }, [readPlan]);

  const short =
    plan?.available_bytes != null &&
    plan.available_bytes < (plan.peak_additional_bytes ?? 0);
  const problem =
    error ?? (short ? t`可用空间不足，可调整存储位置后重试。` : null);

  async function submit() {
    if (!plan || short || busy) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await commands.prepareModel(
        backend,
        id || null,
        plan.fingerprint,
      );
      if (!active.current) return;
      if (outcome === "PlanChanged") {
        snapshot.current = null;
        await readPlan(true);
      } else if (typeof outcome !== "string") {
        const { required, available } = outcome.InsufficientSpace;
        setPlan({
          ...plan,
          available_bytes: available,
          peak_additional_bytes: required,
        });
        setError(t`可用空间不足，可调整存储位置后重试。`);
      } else {
        onStarted(outcome);
      }
    } catch {
      if (active.current) setError(t`准备任务未能发起，请重试。`);
    } finally {
      if (active.current) setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {listen === "multi_role"
              ? t`准备音色`
              : listen
                ? t`准备旁白`
                : t`准备模型资源`}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="gap-3">
          <DialogDescription
            className="font-medium text-foreground"
            title={modelId(model)}
          >
            {name}
          </DialogDescription>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {plan ? (
            <dl className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-2 text-sm tabular-nums">
              {plan.weights && (
                <>
                  <dt className="text-muted-foreground">
                    <Trans>权重来源</Trans>
                  </dt>
                  <dd className="min-w-0 text-right wrap-anywhere">
                    {plan.weights.source}
                  </dd>
                  <dt className="text-muted-foreground">
                    <Trans>权重大小</Trans>
                  </dt>
                  <dd className="text-right">
                    {formatBytes(plan.weights.size_bytes)}
                  </dd>
                  <dt className="text-muted-foreground">
                    <Trans>权重许可</Trans>
                  </dt>
                  <dd className="text-right">{plan.weights.license}</dd>
                </>
              )}
              <dt>
                <Trans>待下载体积</Trans>
              </dt>
              <dd className="text-right font-medium">
                {formatBytes(plan.download_bytes)}
              </dd>
              <dt className="text-muted-foreground">
                <Trans>峰值额外空间</Trans>
              </dt>
              <dd className="text-right">
                {formatBytes(plan.peak_additional_bytes)}
              </dd>
              <dt className="text-muted-foreground">
                <Trans>可用空间</Trans>
              </dt>
              <dd
                className={short ? "text-right text-destructive" : "text-right"}
              >
                {formatBytes(plan.available_bytes)}
              </dd>
              <dt className="col-span-2 mt-1 border-t pt-3 text-xs text-muted-foreground">
                <Trans>存储位置</Trans>
              </dt>
              <dd className="col-span-2 flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 text-xs break-all">
                  {plan.cache_dir}
                </span>
                <OpenModelCacheButton variant="ghost" />
              </dd>
            </dl>
          ) : (
            !error && (
              <p role="status">
                <Trans>正在读取下载计划…</Trans>
              </p>
            )
          )}
          {listen && (
            <p className="text-xs leading-5 text-muted-foreground">
              {listen === "multi_role" ? (
                <Trans>
                  下载完成后自动配音并播放。缺少角色分析时，将使用当前分析模型。
                </Trans>
              ) : (
                <Trans>模型就绪后，自动开始朗读本章。</Trans>
              )}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="ghost"
            className="text-muted-foreground sm:mr-auto"
            onClick={() => {
              onClose();
              openSettings("storage");
            }}
          >
            <Trans>存储设置</Trans>
          </Button>
          <DialogClose render={<Button variant="outline" />}>
            <Trans>取消</Trans>
          </DialogClose>
          {!plan && error ? (
            <Button
              onClick={() => {
                snapshot.current = null;
                void readPlan(false);
              }}
            >
              <Trans>重新读取</Trans>
            </Button>
          ) : (
            <Button
              disabled={busy || !plan || short}
              onClick={() => void submit()}
            >
              <DownloadIcon data-icon="inline-start" />
              {busy ? t`正在提交…` : listen ? t`下载并开始听` : t`开始准备`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

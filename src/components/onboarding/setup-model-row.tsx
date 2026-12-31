import { Trans } from "@lingui/react/macro";
import { DownloadIcon, PauseIcon, SquareIcon } from "@/components/icons";
import { ModelLogo } from "@/components/models/model-logo";
import {
  ModelFailureNotice,
  ResourceProgressPanel,
  ResourceStatus,
} from "@/components/models/model-resource-feedback";
import {
  RecommendationBadge,
  type RecommendationKind,
} from "@/components/models/speech-recommendation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { InferenceDevice } from "@/lib/bindings";
import {
  failureKind,
  type ModelEntry,
  modelId,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";

export function SetupModelRow({
  entry,
  title,
  recommendationKind,
  device,
  summary,
  actions: {
    busyModelId,
    actionIssue,
    onPrepare,
    onStop,
    onOpenEndpointSettings,
  },
}: {
  entry: ModelEntry;
  title?: string;
  recommendationKind?: RecommendationKind;
  device?: InferenceDevice;
  summary?: string;
  actions: {
    busyModelId: string | null;
    actionIssue: { modelId: string; message: string } | null;
    onPrepare: (entry: ModelEntry) => void;
    onStop: (entry: ModelEntry, action: "pause" | "cancel") => void;
    onOpenEndpointSettings: () => void;
  };
}) {
  const id = modelId(entry);
  const busy = busyModelId === id;
  const state = variantOf(entry.resource);
  const isReady = state === "Ready";
  const isActive = state === "Downloading" || state === "Preparing";
  const isPaused = state === "Paused";
  const failure = failureKind(entry.resource);

  const primaryAction = recommendationKind === "primary" && state !== "Failed";

  return (
    <li className="space-y-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
          <ModelLogo
            backend={entry.backend}
            model={entry.model}
            size={title ? "sm" : "default"}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{title ?? entry.name}</span>
              {title && (
                <span className="text-xs text-muted-foreground">
                  {entry.name}
                  {entry.purpose === "asr" && entry.technical_spec
                    ? ` ${entry.technical_spec}`
                    : null}
                </span>
              )}
              {recommendationKind && (
                <RecommendationBadge kind={recommendationKind} />
              )}
              {device && (
                <Badge
                  variant={
                    device === "Metal" || device === "Cuda"
                      ? "secondary"
                      : "outline"
                  }
                >
                  {synthesisDeviceLabel(device)}
                </Badge>
              )}
            </div>
            {summary && (
              <p className="text-xs leading-5 text-muted-foreground">
                {summary}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3">
          {!isActive && !isPaused && (
            <ResourceStatus
              resource={entry.resource}
              name={entry.name}
              layout="compact"
            />
          )}
          <div className="flex items-center gap-1.5 empty:hidden">
            {isActive ? (
              <>
                {state === "Downloading" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onStop(entry, "pause")}
                  >
                    <PauseIcon data-icon="inline-start" />
                    <Trans>暂停</Trans>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={
                    busy ||
                    (typeof entry.resource !== "string" &&
                      entry.resource.Preparing?.phase === "Cancelling")
                  }
                  onClick={() => onStop(entry, "cancel")}
                >
                  <SquareIcon data-icon="inline-start" />
                  <Trans>取消</Trans>
                </Button>
              </>
            ) : isPaused ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onPrepare(entry)}
                >
                  <DownloadIcon data-icon="inline-start" />
                  {typeof entry.resource !== "string" &&
                  entry.resource.Interrupted ? (
                    <Trans>继续准备</Trans>
                  ) : (
                    <Trans>继续下载</Trans>
                  )}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onStop(entry, "cancel")}
                >
                  <Trans>取消</Trans>
                </Button>
              </>
            ) : !isReady ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                variant={primaryAction ? "default" : "outline"}
                onClick={() => onPrepare(entry)}
              >
                <DownloadIcon data-icon="inline-start" />
                {state === "Failed" ? (
                  <Trans>重试</Trans>
                ) : state === "Partial" ? (
                  <Trans>补齐下载</Trans>
                ) : (
                  <Trans>下载</Trans>
                )}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {(isActive || isPaused) && (
        <ResourceProgressPanel resource={entry.resource} inline />
      )}

      {actionIssue?.modelId === id && (
        <p role="alert" className="text-sm text-destructive">
          {actionIssue.message}
        </p>
      )}
      {failure && (
        <ModelFailureNotice
          failure={failure}
          onOpenSettings={onOpenEndpointSettings}
        />
      )}
    </li>
  );
}

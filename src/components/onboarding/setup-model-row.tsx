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
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";

export function SetupModelRow({
  entry,
  recommendationKind,
  device,
  summary,
  busy,
  onPrepare,
  onStop,
  onOpenEndpointSettings,
}: {
  entry: ModelEntry;
  recommendationKind?: RecommendationKind;
  device?: InferenceDevice;
  summary?: string;
  busy: boolean;
  onPrepare: (entry: ModelEntry) => void;
  onStop: (entry: ModelEntry, action: "pause" | "cancel") => void;
  onOpenEndpointSettings: () => void;
}) {
  const state = variantOf(entry.resource);
  const isReady = state === "Ready";
  const isActive = state === "Downloading" || state === "Preparing";
  const isPaused = state === "Paused";
  const failure = failureKind(entry.resource);
  const activeDevice = device ?? entry.available_devices[0];
  const primaryAction =
    recommendationKind !== "lighter" && state !== "Failed";

  return (
    <li className="space-y-3 py-4 first:pt-3 last:pb-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <ModelLogo backend={entry.backend} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{entry.name}</span>
              {recommendationKind && (
                <RecommendationBadge kind={recommendationKind} />
              )}
              {activeDevice && (
                <Badge
                  variant={
                    activeDevice === "Metal" || activeDevice === "Cuda"
                      ? "secondary"
                      : "outline"
                  }
                >
                  {synthesisDeviceLabel(activeDevice)}
                </Badge>
              )}
            </div>
            {summary && (
              <p className="text-xs leading-5 text-muted-foreground">
                {summary}
              </p>
            )}
            <ResourceStatus
              resource={entry.resource}
              name={entry.name}
              layout="compact"
            />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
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

      {(isActive || isPaused) && (
        <ResourceProgressPanel resource={entry.resource} />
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

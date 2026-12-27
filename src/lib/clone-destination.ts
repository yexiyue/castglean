import type { SetupAction } from "./clone-analytics";
import { currentCloneEpoch, captureAnalyticsEvent } from "./telemetry";

type Arrival = {
  action: SetupAction;
  first_run: boolean;
  epoch: number;
  expires: number;
};
let pending: Arrival | undefined;

export function expectSetupDestination(
  action: SetupAction,
  first_run: boolean,
) {
  const epoch = currentCloneEpoch();
  pending =
    epoch === null
      ? undefined
      : { action, first_run, epoch, expires: performance.now() + 30000 };
}
export function setupDestinationVisible(action: SetupAction) {
  const choice = pending;
  if (choice?.action !== action) return;
  pending = undefined;
  if (
    choice.epoch !== currentCloneEpoch() ||
    performance.now() > choice.expires
  )
    return;
  captureAnalyticsEvent("setup_voice_destination_viewed", {
    action,
    first_run: choice.first_run,
  });
}

import { beforeEach, expect, it, vi } from "vitest";
import { captureAnalyticsEvent, currentCloneEpoch } from "@/lib/telemetry";
import {
  auxiliaryPreparationReporter,
  recordAuxiliaryViews,
} from "./setup-auxiliary-models";

vi.mock("@/hooks/use-model-resources", () => ({}));
vi.mock("@/lib/telemetry", () => ({
  captureAnalyticsEvent: vi.fn(),
  currentCloneEpoch: vi.fn(),
}));

const missing = {
  backend: "asr",
  model: "sensevoice-small-int8",
  resource: { Missing: { missing_bytes: 100 } },
};
const ready = { ...missing, resource: "Ready" as const };
const speech = { ...missing, backend: "qwen", model: "0.6b-base" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentCloneEpoch).mockReturnValue(1);
});

it("counts each displayed model once per wizard across refreshes and step changes", () => {
  const viewed = new Set<string>();
  const show = (entry: typeof missing | typeof ready) =>
    recordAuxiliaryViews([{ entry }, { entry: speech }], viewed, true);
  show(missing);
  show(missing);
  show(ready);
  show({ ...ready, model: "qwen3-asr-0.6b" });
  expect(vi.mocked(captureAnalyticsEvent).mock.calls).toEqual([
    [
      "setup_auxiliary_model_viewed",
      {
        first_run: true,
        kind: "transcription",
        model: "sensevoice",
        ready: false,
      },
    ],
    [
      "setup_auxiliary_model_viewed",
      {
        first_run: true,
        kind: "transcription",
        model: "qwen3_asr",
        ready: true,
      },
    ],
  ]);
});

it("counts only a new start once per confirmation under unchanged consent", () => {
  auxiliaryPreparationReporter(ready, false)?.("Started");
  auxiliaryPreparationReporter(speech, false)?.("Started");
  auxiliaryPreparationReporter(missing, false)?.("AlreadyReady");
  auxiliaryPreparationReporter(missing, false)?.("AlreadyPreparing");
  const revoked = auxiliaryPreparationReporter(missing, false);
  vi.mocked(currentCloneEpoch).mockReturnValue(null);
  const disabled = auxiliaryPreparationReporter(missing, false);
  vi.mocked(currentCloneEpoch).mockReturnValue(3);
  revoked?.("Started");
  disabled?.("Started");
  const report = auxiliaryPreparationReporter(missing, false);
  expect(captureAnalyticsEvent).not.toHaveBeenCalled();
  report?.("Started");
  report?.("Started");
  expect(captureAnalyticsEvent).toHaveBeenCalledExactlyOnceWith(
    "setup_auxiliary_model_requested",
    {
      first_run: false,
      kind: "transcription",
      model: "sensevoice",
      ready: false,
    },
  );
});

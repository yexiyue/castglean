import { describe, expect, it } from "vitest";
import { listeningRecovery } from "./listening-status";

describe("listening recovery", () => {
  it("keeps temporary provider failures separate from connection setup", () => {
    for (const code of [
      "rate_limited",
      "timeout",
      "network",
      "service_unavailable",
    ])
      expect(listeningRecovery(`analysis_${code}`)).toBeNull();
    expect(listeningRecovery("analysis_permission_denied")).toBe("connection");
    expect(listeningRecovery("analysis_model_not_found")).toBe("model");
  });
  it("keeps casting restrictions separate from missing resources", () => {
    expect(listeningRecovery("no_matching_voice")).toBe("casting");
    expect(listeningRecovery("voice_route_changed")).toBe("casting");
    expect(listeningRecovery("model_required")).toBe("resources");
    expect(listeningRecovery("unit_synthesis_failed")).toBe("device");
    expect(listeningRecovery("generation_failed")).toBeNull();
  });
});

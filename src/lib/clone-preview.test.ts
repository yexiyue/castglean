import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioJob_Serialize as StudioJob } from "./bindings";
import { cloneProperties } from "./clone-analytics";
import { stageCloneReview } from "./clone-application";
import {
  expectSetupDestination,
  setupDestinationVisible,
} from "./clone-destination";
import { ClonePreviews } from "./clone-preview";

const telemetry = vi.hoisted(() => ({
  epoch: 2 as number | null,
  track: vi.fn(),
}));
vi.mock("./telemetry", () => ({
  captureAnalyticsEvent: telemetry.track,
  currentCloneEpoch: () => telemetry.epoch,
}));
function result(
  id: number,
  model: string,
  state: StudioJob["state"] = "Succeeded",
): StudioJob {
  return {
    id,
    sequence: id,
    started_at: 0,
    completed: 0,
    total: 0,
    report: null,
    stage: "done",
    state,
    error: null,
    candidate: null,
    audio: state === "Succeeded" ? "private-audio" : null,
    request: {
      kind: "audition",
      model,
      backend: "qwen",
      device: "Cpu",
      voice: { kind: "candidate", id: "private-id" },
      text: "private-script",
      style: null,
    },
  };
}
const events = () => telemetry.track.mock.calls.map((call) => call[0]);
describe("clone preview analytics", () => {
  beforeEach(() => {
    telemetry.epoch = 2;
    telemetry.track.mockClear();
  });
  it("deduplicates acknowledgements and terminal snapshots and requires actual media playback", () => {
    const previews = new ClonePreviews();
    previews.register("private-id", "mic");
    const jobs = [
      result(1, "0.6b-base"),
      result(2, "1.7b-base", "Failed"),
      result(3, "1.7b-base"),
      result(4, "private-model", "Cancelled"),
    ];
    for (const job of jobs) {
      for (let copy = 0; copy < 2; copy++) {
        previews.accept(
          job.id,
          job.request,
          job.id === 3
            ? (previews.retry(2) ?? { kind: "custom" })
            : { kind: "same" },
          performance.now(),
          2,
        );
        previews.observe(job);
      }
    }
    expect(
      events().filter((e) => e === "voice_clone_preview_requested"),
    ).toHaveLength(4);
    expect(
      events().filter((e) => e === "voice_clone_preview_completed"),
    ).toHaveLength(2);
    expect(
      events().filter((e) => e === "voice_clone_preview_failed"),
    ).toHaveLength(2);
    expect(events()).not.toContain("voice_clone_preview_played");
    for (const job of [...jobs, ...jobs]) previews.played(job, jobs);
    expect(
      events().filter((e) => e === "voice_clone_preview_played"),
    ).toHaveLength(2);
    expect(
      events().filter((e) => e === "voice_clone_comparison_used"),
    ).toHaveLength(3);
    expect(telemetry.track.mock.calls[4][1].retry).toBe(true);
    expect(JSON.stringify(telemetry.track.mock.calls)).not.toContain("private");
    for (const [name, props] of telemetry.track.mock.calls)
      expect(cloneProperties(name, props)).not.toBeNull();
  });
  it("ignores terminal and playback receipts for another candidate", () => {
    const session = new ClonePreviews();
    const job = result(1, "1.7b-base");
    session.register("private-id", "file");
    session.accept(1, job.request, { kind: "custom" }, 10, 2);
    const other = result(1, "1.7b-base");
    if (other.request.kind !== "audition") throw new Error("fixture");
    other.request.voice = { kind: "candidate", id: "other" };
    session.observe(other);
    session.played(other, [other]);
    expect(events()).toEqual(["voice_clone_preview_requested"]);
    session.played(job, [job]);
    expect(events()).toContain("voice_clone_preview_completed");
    expect(events()).toContain("voice_clone_preview_played");
  });
  it("drops outstanding results across revocation and candidate removal", () => {
    const session = new ClonePreviews();
    const job = result(1, "1.7b-base");
    session.register("private-id", "file");
    session.accept(1, job.request, { kind: "custom" }, 10, 2);
    telemetry.epoch = null;
    session.observe(job);
    telemetry.epoch = 3;
    session.played(job, [job]);
    session.forget("private-id");
    session.accept(2, job.request, { kind: "custom" }, 20, 3);
    expect(events()).toEqual(["voice_clone_preview_requested"]);
  });
  it("counts retained mic replacements separately from preview retries and resets at consent and source changes", () => {
    const session = new ClonePreviews();
    for (let i = 0; i < 5; i++) session.replace("mic");
    session.register("private-id", "mic");
    session.complete("private-id", true);
    session.replace("mic");
    session.replace("file");
    session.replace("mic");
    telemetry.epoch = 3;
    session.replace("mic");
    session.replace(null);
    const summaries = telemetry.track.mock.calls.map(
      ([, properties]) => properties,
    );
    expect(summaries.map((fields) => fields.rerecord_bucket)).toEqual([
      "0",
      "1",
      "2",
      "3_plus",
      "3_plus",
      "0",
      undefined,
      "0",
    ]);
    for (const fields of summaries) {
      expect(fields.retry_bucket).toBe("0");
      expect(
        cloneProperties("voice_clone_attempt_ended", fields),
      ).not.toBeNull();
    }
    expect(
      cloneProperties("voice_clone_attempt_ended", {
        ...summaries[0],
        rerecord_bucket: "private",
      }),
    ).toBeNull();
  });
  it("only forwards the reviewed quality and explicit preference with the same consent", () => {
    const session = new ClonePreviews();
    session.replace("mic");
    session.replace("mic");
    session.ready(false, false, "review");
    session.register("private-id", "mic");
    const job = result(1, "1.7b-base");
    session.accept(1, job.request, { kind: "same" }, performance.now(), 2);
    session.played(job, [job]);
    session.feedback("private-id");
    expect(session.saveFacts("private-id")).toEqual({
      first_attempt_accepted: true,
      quality: "review",
      retry_bucket: "0",
      rerecord_bucket: "1",
      selected_model: null,
    });
    session.accept(
      2,
      job.request,
      { kind: "same", retry: true },
      performance.now(),
      2,
    );
    session.feedback("private-id", "qwen/1.7b-base");
    expect(session.saveFacts("private-id")).toMatchObject({
      first_attempt_accepted: false,
      retry_bucket: "1",
      selected_model: "qwen/1.7b-base",
    });
    telemetry.epoch = 3;
    expect(session.saveFacts("private-id")).toBeNull();
  });
  it("keeps retained recommendations through bounded history and discards them on restore or withdrawal", () => {
    const session = new ClonePreviews();
    session.replace("file");
    session.offered();
    for (let i = 0; i < 8; i++)
      session.edited({
        trim: true,
        dc: false,
        normalize: false,
        recommended: i === 0,
      });
    session.reverted();
    expect(session.ready(false, false)).toMatchObject({
      recommended_accepted: true,
      processed: true,
    });
    session.reverted(true);
    expect(session.ready(false, false)).toMatchObject({
      recommended_accepted: false,
      processed: false,
    });
    telemetry.epoch = 3;
    expect(session.ready(false, false)).toEqual({});
  });
  it("emits only one summary per closed draft, even on replay and removal", () => {
    const session = new ClonePreviews();
    session.replace("file");
    session.replace("mic");
    session.offered();
    session.edited({
      trim: true,
      dc: true,
      normalize: false,
      recommended: true,
    });
    session.reverted();
    session.reverted(true);
    expect(
      telemetry.track.mock.calls
        .filter(([name]) => name === "voice_reference_processing_result")
        .map(([, props]) => props.operation),
    ).toEqual(["trim", "dc"]);
    expect(session.ready(true, true)).toEqual({
      recommended_offered: true,
      recommended_accepted: false,
      processed: false,
    });
    const job = result(1, "1.7b-base");
    session.register("private-id", "mic");
    session.register("private-id", "mic");
    session.accept(1, job.request, { kind: "custom" }, 10, 2);
    session.observe(job);
    session.played(job, [job]);
    session.feedback("private-id");
    session.complete("private-id", true);
    session.complete("private-id", true);
    session.forget("private-id");
    const summaries = telemetry.track.mock.calls.filter(
      ([name]) => name === "voice_clone_attempt_ended",
    );
    expect(summaries).toHaveLength(2);
    expect(summaries[0][1]).toMatchObject({
      source_kind: "file",
      outcome: "cancelled",
    });
    expect(summaries[1][1]).toMatchObject({
      source_kind: "mic",
      outcome: "success",
      reverted: true,
      recommended_offered: true,
      recommended_accepted: true,
      asr_used: true,
      asr_edited: true,
      feedback_given: true,
      preview_played: true,
      first_attempt_accepted: true,
    });
    for (const [name, props] of summaries)
      expect(cloneProperties(name, props)).not.toBeNull();
  });
  it("counts a matching setup arrival only once within the consent window", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      expectSetupDestination("create_voice", true);
      setupDestinationVisible("enter_library");
      setupDestinationVisible("create_voice");
      setupDestinationVisible("create_voice");
      expectSetupDestination("official_voices", true);
      now.mockReturnValue(30001);
      setupDestinationVisible("official_voices");
      expectSetupDestination("finish", false);
      telemetry.epoch = 4;
      setupDestinationVisible("finish");
      telemetry.epoch = null;
      expectSetupDestination("import_first_book", true);
      telemetry.epoch = 5;
      setupDestinationVisible("import_first_book");
      expect(telemetry.track.mock.calls).toEqual([
        [
          "setup_voice_destination_viewed",
          { action: "create_voice", first_run: true },
        ],
      ]);
    } finally {
      now.mockRestore();
    }
  });
  it("does not carry a character or revision to another book", () => {
    const session: Record<string, unknown> = {};
    const origin = {
      projectId: "first",
      projectRevision: 8,
      target: { kind: "character", character_id: "a" },
      label: "A",
    } as const;
    const choice = { voiceId: "v" } as const;
    const ticket = stageCloneReview(session, "first", choice, origin);
    expect(session.pendingClone).toMatchObject({
      ticket,
      projectRevision: 8,
      target: origin.target,
    });
    expect(stageCloneReview(session, "second", choice, origin)).not.toBe(
      ticket,
    );
    expect(session.pendingClone).toMatchObject({
      projectId: "second",
      projectRevision: undefined,
      target: { kind: "narrator" },
    });
  });
  it("rejects free-form feedback, custom model IDs and raw errors", () => {
    for (const unsafe of [
      { reason: "private-text" },
      { model: "private-model" },
      { error: "private-error" },
      { candidate: "private-id" },
    ])
      expect(
        cloneProperties("voice_clone_feedback_submitted", {
          rating: "up",
          model: "qwen/1.7b-base",
          ...unsafe,
        }),
      ).toBeNull();
  });
});

import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelEntry, StudioJob_Serialize } from "@/lib/bindings";
import { cloneProperties } from "@/lib/clone-analytics";
import { VoicePlayback } from "@/lib/voice-playback";
import { CloneAudition } from "./clone-audition";
import { changedAuditionModel } from "./clone-audition-analytics";
import {
  auditionInput,
  recordClonePlayback,
  runCloneAudition,
} from "./clone-audition-job";
import { appendTakes, canSave } from "./listen-batch";

const telemetry = vi.hoisted(() => ({
  epoch: 7 as number | null,
  track: vi.fn(),
}));
vi.mock("@/lib/telemetry", () => ({
  currentCloneEpoch: () => telemetry.epoch,
  captureAnalyticsEvent: telemetry.track,
}));
vi.mock("@/lib/desktop-session", () => ({
  useWorkspaceState: () => [null],
}));

const model: ModelEntry = {
  purpose: "speech",
  name: "MOSS Realtime",
  backend: "moss",
  model: "realtime-1.7b",
  compiled_devices: ["Cpu"],
  available_devices: ["Cpu"],
  voice_catalog: [],
  default_voice: "",
  voices: 0,
  capabilities: {
    preset: false,
    reference_cloning: true,
    style: false,
    narration_style: false,
  },
  resource: "Ready",
};
const catalog = {
  entries: [model],
  recommended: "moss/realtime-1.7b",
  loading: false,
  error: null,
};
vi.mock("@/hooks/use-clone-recommendation", () => ({
  useCloneRecommendation: () => catalog,
}));
vi.mock("@/hooks/use-model-resources", () => ({
  useModelResources: () => catalog,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: () => null,
}));

function render(row: ReturnType<typeof example>["row"], disabled = false) {
  return renderToStaticMarkup(
    <I18nProvider i18n={setupI18n({ locale: "zh", messages: { zh: {} } })}>
      <CloneAudition
        row={row}
        onChange={vi.fn()}
        onBusy={vi.fn()}
        disabled={disabled}
      />
    </I18nProvider>,
  );
}

function example() {
  const batch = appendTakes(
    null,
    [{ audio: "take", file_name: "", duration: 4 }],
    {
      name: "A",
      description: "B",
      origin: null,
      epoch: 7,
      entry: "library",
    },
    String,
  );
  if (!batch) throw new Error("fixture");
  const row = batch.rows[0];
  batch.primary = row.clip.id;
  row.include = true;
  Object.assign(row.clip, {
    transcript: "  reference  ",
    confirmed: true,
    rights: true,
  });
  const job: StudioJob_Serialize = {
    id: 5,
    sequence: 12,
    started_at: 0,
    completed: 0,
    total: 0,
    report: null,
    state: "Succeeded",
    stage: "completed",
    audio: "result",
    candidate: null,
    error: null,
    request: {
      kind: "audition",
      backend: model.backend,
      model: model.model,
      device: "Cpu",
      text: "new line",
      style: null,
      voice: { kind: "candidate", id: "temp" },
    },
  };
  const host = {
    previewVoiceReference: vi.fn(async () => "temp"),
    startVoiceJob: vi.fn(async () => job.id),
    voiceStudioSnapshot: vi.fn(async () => ({
      sequence: 12,
      jobs: [job],
      candidates: [],
    })),
    cancelVoiceJob: vi.fn(async () => null),
    dismissVoiceJob: vi.fn(async () => null),
    discardVoiceCandidate: vi.fn(async () => null),
    markClonePreviewPlayed: vi.fn(async () => null),
  };
  const controller = new AbortController();
  const generate = (progress = (_state: StudioJob_Serialize["state"]) => {}) =>
    runCloneAudition(
      host,
      row,
      model,
      " new line ",
      controller.signal,
      progress,
      { batch },
      "custom",
    );
  const played = () =>
    recordClonePlayback(host, row, job, () => !controller.signal.aborted, {
      batch,
    });
  return { batch, row, job, host, controller, generate, played };
}

describe("current take audition", () => {
  afterEach(() => {
    catalog.entries = [model];
    telemetry.track.mockReset();
    telemetry.epoch = 7;
  });

  it("waits for a non-paused playing event and its receipt, even on autoplay", async () => {
    const { generate, played, host } = example();
    await generate();
    const media = Object.assign(new EventTarget(), {
      paused: true,
      play: async () => {},
      pause: vi.fn(),
      load: vi.fn(),
      removeAttribute: vi.fn(),
    });
    const player = new VoicePlayback(
      {
        voiceAudioLease: async () => null,
        voiceAudioWaveform: async () => ({ duration: 1, peaks: [[0.5]] }),
      },
      () => media as unknown as HTMLAudioElement,
      vi.fn(),
    );
    let receipt: Promise<boolean> | undefined;
    await player.play("result", "label", undefined, true, () => {
      receipt = played();
    });
    media.dispatchEvent(new Event("playing"));
    expect(host.markClonePreviewPlayed).not.toHaveBeenCalled();
    media.paused = false;
    media.dispatchEvent(new Event("playing"));
    expect(telemetry.track).toHaveBeenCalledTimes(2);
    await expect(receipt).resolves.toBe(true);
    expect(telemetry.track).toHaveBeenLastCalledWith(
      "voice_clone_preview_played",
      expect.anything(),
    );
    await player.stop();
  });

  it("keeps analytics failures out of the audition and receipt paths", async () => {
    const { generate, played, row, batch, job } = example();
    telemetry.track.mockImplementation(() => {
      throw new Error("transport");
    });
    changedAuditionModel({ batch }, row, model, {
      ...model,
      model: "nano-candle",
    });
    await expect(generate()).resolves.toBe(job);
    await expect(played()).resolves.toBe(true);
    expect(telemetry.track).toHaveBeenCalledTimes(4);
  });

  it("counts one validated attempt and one confirmed playing receipt without private fields", async () => {
    const { host, generate, played, row } = example();
    row.clip.source_kind = "system";
    host.startVoiceJob.mockRejectedValueOnce("lost response");
    await generate();
    host.markClonePreviewPlayed.mockRejectedValueOnce("private failure");
    await expect(played()).rejects.toBe("private failure");
    expect(telemetry.track).toHaveBeenCalledTimes(2);
    await Promise.all([played(), played()]);
    await played();
    const props = { model: "moss/realtime-1.7b", device: "Cpu" };
    expect(telemetry.track.mock.calls).toEqual([
      [
        "voice_clone_preview_requested",
        { ...props, source_kind: "system", text_kind: "custom", retry: false },
      ],
      [
        "voice_clone_preview_completed",
        { ...props, elapsed_ms: expect.any(Number), outcome: "success" },
      ],
      [
        "voice_clone_preview_played",
        {
          ...props,
          elapsed_ms: expect.any(Number),
          source_kind: "system",
          first_attempt: true,
        },
      ],
    ]);
    for (const [name, fields] of telemetry.track.mock.calls)
      expect(cloneProperties(name, fields)).not.toBeNull();
  });

  it("separates cancellation from failure and preserves first-result attribution on retry", async () => {
    const { host, generate, played } = example();
    await generate();
    host.startVoiceJob.mockRejectedValueOnce("private failure");
    await expect(generate()).rejects.toBe("private failure");
    await played();
    const cancelled = example();
    const pending = cancelled.generate();
    cancelled.controller.abort();
    await pending;
    expect(telemetry.track.mock.calls.map(([name]) => name)).toEqual([
      "voice_clone_preview_requested",
      "voice_clone_preview_completed",
      "voice_clone_preview_requested",
      "voice_clone_preview_failed",
      "voice_clone_preview_played",
      "voice_clone_preview_requested",
      "voice_clone_preview_failed",
    ]);
    const fields = telemetry.track.mock.calls.map(([, props]) => props);
    expect(fields[2].retry).toBe(true);
    expect(fields[3]).toMatchObject({ outcome: "failed", reason: "other" });
    expect(fields[4].first_attempt).toBe(true);
    expect(fields[6]).toMatchObject({
      outcome: "cancelled",
      reason: "interrupted",
    });
    expect(JSON.stringify(fields)).not.toContain("private");
  });

  it("drops stale requests, completions and late playback receipts", async () => {
    const inactive = example();
    inactive.batch.epoch = null;
    await inactive.generate();
    await inactive.played();
    expect(telemetry.track).not.toHaveBeenCalled();
    const first = example();
    const pending = first.generate();
    telemetry.epoch = 8;
    await pending;
    await first.played();
    expect(telemetry.track).toHaveBeenCalledTimes(1);
    for (const change of ["take", "epoch"]) {
      telemetry.track.mockClear();
      const next = example();
      next.batch.epoch = telemetry.epoch;
      await next.generate();
      const receipt = next.played();
      if (change === "take") next.batch.active = "another";
      else telemetry.epoch = 9;
      await receipt;
      expect(telemetry.track).toHaveBeenCalledTimes(2);
    }
  });

  it("only counts explicit changes between distinct models in the active batch", () => {
    const { row, batch } = example();
    const next = { ...model, model: "unlisted" };
    changedAuditionModel({ batch }, row, undefined, model);
    changedAuditionModel({ batch }, row, model, { ...model });
    changedAuditionModel({ batch }, row, model, next);
    telemetry.epoch = null;
    changedAuditionModel({ batch }, row, next, model);
    expect(telemetry.track.mock.calls).toEqual([
      [
        "voice_clone_model_changed",
        {
          from_model: "moss/realtime-1.7b",
          to_model: "other",
        },
      ],
    ]);
  });

  it("renders the recommendation and gates generation independently of saving", () => {
    const { row, batch } = example();
    const html = render(row);
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="试听模型"');
    expect(html).toContain("MOSS Realtime（推荐）");
    expect(html).toContain("已就绪 · CPU");
    expect(html).not.toContain("inline-model-prompt");
    expect(html).not.toMatch(/<button[^>]* disabled=/);
    expect(render(row, true)).toMatch(/<button[^>]* disabled=/);
    row.clip.rights = false;
    expect(render(row)).toMatch(/<button[^>]* disabled=/);
    row.clip.rights = true;
    catalog.entries = [];
    expect(render(row)).toMatch(/<button[^>]* disabled=/);
    expect(canSave(batch)).toBe(true);
  });

  it("restores unsent text and an unavailable manual model only for their own take", () => {
    const { row } = example();
    row.auditionText = "未提交的新句";
    row.auditionModel = "missing/model";
    const html = render(row);
    expect(html).toContain("未提交的新句");
    expect(html).toContain("已选模型不可用");
    expect(render(example().row)).not.toContain("未提交的新句");
    row.auditionText = "";
    expect(render(row)).not.toContain("雨停了");
  });

  it("offers inline preparation while keeping the reviewed take saveable", () => {
    const { row, batch } = example();
    const states: [ModelEntry["resource"], string, string][] = [
      [{ Missing: { missing_bytes: 1000000 } }, "未下载 · CPU", "下载 (1 MB)"],
      [
        { Paused: { downloaded_bytes: 250, total_bytes: 1000 } },
        "已暂停 · CPU",
        "继续下载",
      ],
      [
        { Failed: { error: "Network", missing_bytes: 625 } },
        "网络失败 · CPU",
        "重试",
      ],
    ];
    for (const [resource, detail, action] of states) {
      catalog.entries = [{ ...model, resource }];
      const html = render(row);
      expect(html).toContain(detail);
      expect(html).toContain('data-slot="inline-model-prompt"');
      expect(html).toContain(action);
      expect(html).toMatch(/<button[^>]* disabled=[^>]*>试听克隆/);
      expect(canSave(batch)).toBe(true);
    }
  });

  it("ignores recommendations without cloning or a usable device", () => {
    const { row, batch } = example();
    for (const entry of [
      { ...model, available_devices: [] },
      {
        ...model,
        capabilities: { ...model.capabilities, reference_cloning: false },
      },
    ]) {
      catalog.entries = [entry];
      const html = render(row);
      expect(html).not.toContain("MOSS Realtime（推荐）");
      expect(html).toContain("暂无可用的克隆模型");
      expect(html).not.toContain("inline-model-prompt");
      expect(canSave(batch)).toBe(true);
    }
  });

  it("checks consent, transcript, text, model readiness and model-specific duration before IPC", async () => {
    const { row, host, generate } = example();
    for (const change of [
      { confirmed: false },
      { rights: false },
      { transcript: " " },
      { transcript: "文".repeat(5500) },
    ]) {
      expect(
        auditionInput(
          { ...row, clip: { ...row.clip, ...change } },
          model,
          "ok",
        ),
      ).toBeNull();
    }
    for (const text of ["", "a\0", "a".repeat(501)])
      expect(auditionInput(row, model, text)).toBeNull();
    expect(
      auditionInput(row, { ...model, available_devices: [] }, "ok"),
    ).toBeNull();
    expect(
      auditionInput(
        row,
        { ...model, resource: { Missing: { missing_bytes: null } } },
        "ok",
      ),
    ).toBeNull();
    row.clip.selected.duration = 11;
    expect(auditionInput(row, { ...model, model: "nano" }, "ok")).toBeTruthy();
    await expect(generate()).rejects.toThrow();
    expect(host.previewVoiceReference).not.toHaveBeenCalled();
  });

  it("keeps the source, commits the job, and only marks playback after a successful receipt", async () => {
    const { row, host, job, generate, played } = example();
    await generate();
    expect(host.previewVoiceReference).toHaveBeenCalledWith(
      "take",
      "reference",
      true,
    );
    expect(host.startVoiceJob).toHaveBeenCalledWith(
      expect.any(String),
      job.request,
    );
    expect(row.clip).toMatchObject({
      candidate: "temp",
      preview: job,
      played: false,
      selected: { audio: "take" },
    });
    expect(host.markClonePreviewPlayed).not.toHaveBeenCalled();
    host.markClonePreviewPlayed.mockRejectedValueOnce("missing lease");
    await expect(played()).rejects.toBe("missing lease");
    expect(row.clip.played).toBe(false);
    await expect(played()).resolves.toBe(true);
    expect(host.markClonePreviewPlayed).toHaveBeenCalledWith(job.id);
    expect(row.clip.played).toBe(true);
    await expect(played()).resolves.toBe(false);
    expect(host.markClonePreviewPlayed).toHaveBeenCalledTimes(2);
  });

  it("ignores receipts that race with an edit", async () => {
    const { row, generate, played } = example();
    await generate();
    const receipt = played();
    row.previewStale = true;
    await expect(receipt).resolves.toBe(false);
    expect(row.clip.played).toBe(false);
  });

  it("discards a late candidate without starting a job", async () => {
    const { host, controller, generate } = example();
    const pending = generate();
    controller.abort();
    await expect(pending).resolves.toBeNull();
    expect(host.startVoiceJob).not.toHaveBeenCalled();
    expect(host.discardVoiceCandidate).toHaveBeenCalledWith("temp");
  });

  it("waits for the cancelled worker and releases the job before the candidate", async () => {
    const { row, host, controller, generate, job } = example();
    host.voiceStudioSnapshot.mockResolvedValueOnce({
      sequence: 11,
      jobs: [{ ...job, state: "Running", audio: null }],
      candidates: [],
    });
    host.cancelVoiceJob.mockImplementation(async () => {
      expect(host.discardVoiceCandidate).not.toHaveBeenCalled();
      job.state = "Cancelled";
      return null;
    });
    await expect(generate(() => controller.abort())).resolves.toBeNull();
    expect(host.cancelVoiceJob).toHaveBeenCalledWith(job.id);
    expect(host.dismissVoiceJob).toHaveBeenCalledBefore(
      host.discardVoiceCandidate,
    );
    expect(row.clip.preview).toBeNull();
    expect(row.clip.candidate).toBeNull();
  });

  it("never attaches a completed job to a revised take", async () => {
    const { row, host, generate } = example();
    host.startVoiceJob.mockImplementation(async () => {
      row.clip.revision++;
      return 5;
    });
    await expect(generate()).resolves.toBeNull();
    expect(host.dismissVoiceJob).toHaveBeenCalledWith(5);
    expect(host.discardVoiceCandidate).toHaveBeenCalledWith("temp");
    expect(row.clip.preview).toBeNull();
  });

  it("does not adopt or dismiss another request after a lost start reply", async () => {
    const { host, job, generate, row } = example();
    row.clip.candidate = "temp";
    host.startVoiceJob.mockRejectedValueOnce("lost");
    job.request.text = "another script";
    await expect(generate()).rejects.toBe("lost");
    expect(host.dismissVoiceJob).not.toHaveBeenCalled();
    expect(row.clip.preview).toBeNull();
  });

  it("recovers a lost start reply without submitting twice", async () => {
    const { host, job, generate } = example();
    host.startVoiceJob.mockRejectedValueOnce("lost");
    await expect(generate()).resolves.toBe(job);
    expect(host.startVoiceJob).toHaveBeenCalledTimes(1);
  });

  it("keeps the previous result on failure but replaces stale references and resets approval", async () => {
    const { row, host, job, generate } = example();
    const previous = { ...job, id: 1, audio: "old result" };
    Object.assign(row.clip, {
      preview: previous,
      played: true,
      candidate: "old",
    });
    row.approve = true;
    job.state = "Failed";
    await expect(generate()).rejects.toThrow();
    expect(host.dismissVoiceJob).toHaveBeenCalledWith(5);
    expect(host.discardVoiceCandidate).not.toHaveBeenCalled();
    expect(row.clip.preview).toBe(previous);
    expect(row.clip.played).toBe(true);
    row.previewStale = true;
    job.state = "Succeeded";
    await generate();
    expect(host.dismissVoiceJob).toHaveBeenCalledWith(1);
    expect(host.discardVoiceCandidate).toHaveBeenCalledWith("old");
    expect(host.discardVoiceCandidate).toHaveBeenCalledBefore(
      host.previewVoiceReference,
    );
    expect(row).toMatchObject({
      previewStale: false,
      approve: false,
      clip: { preview: job, played: false, candidate: "temp" },
    });
  });
});

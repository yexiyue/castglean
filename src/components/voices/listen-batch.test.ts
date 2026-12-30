import { describe, expect, it, vi } from "vitest";
import {
  appendTakes,
  canSave,
  changeAudio,
  type ListenSnapshot,
  receiveBatch,
  releaseBatch,
  removeTake,
  replaceActiveRow,
  saveBatch,
  setIncluded,
  skipDuplicate,
  validLabel,
} from "./listen-batch";

function snapshot(): ListenSnapshot {
  return {
    ticket: "batch",
    sequence: 12,
    capacity: 8,
    owner: "main",
    source: null,
    capture: null,
    error: null,
    clips: ["a", "b", "c"].map((id) => {
      const selected = { audio: id, file_name: "", duration: 5 };
      return {
        id,
        revision: 1,
        source_kind: "system",
        original: selected,
        selected,
        isolated: null,
        selected_isolated: false,
        interrupted: false,
        limited: false,
        stage: "ready",
        error: null,
        transcript: `${id} text`,
        previous_text: null,
        confirmed: true,
        rights: true,
        candidate: null,
        preview: null,
        played: false,
      };
    }),
  };
}
const defaults = {
  name: "主角",
  description: "平静",
  entry: "project" as const,
  origin: null,
  epoch: null,
};
function draft() {
  const batch = receiveBatch(null, snapshot(), defaults, String);
  if (!batch) throw new Error("no batch");
  for (const row of batch.rows)
    Object.assign(row.clip, { confirmed: true, rights: true });
  batch.rows[0].include = true;
  batch.rows[2].include = true;
  batch.primary = "c";
  return batch;
}
function fixture() {
  const set = {
    revision: 0,
    anchor: "base",
    default_version: "base",
    versions: [],
    mappings: [],
  };
  const host = {
    createVoiceReferenceCandidate: vi.fn(
      async (
        _confirmed: boolean,
        _key: string,
        audio: string,
        _name: string,
        _description: string,
        _text: string,
      ) => `candidate-${audio}`,
    ),
    saveVoiceCandidate: vi.fn(async () => ({
      id: "voice",
      origin: { kind: "imported" as const },
      name: "主角",
      transcript: "c text",
      description: "平静",
      created_at: null,
      imported_at: null,
      duration: 5,
      bytes: null,
    })),
    referenceSet: vi.fn(async () => set),
    editReferenceSet: vi.fn(
      async (_id: string, expected: number, _key: string, _edit: unknown) => ({
        ...set,
        revision: expected + 1,
      }),
    ),
    discardVoiceCandidate: vi.fn(async () => null),
    discardVoiceReferenceAudio: vi.fn(async (id: string) => {
      void id;
      return null;
    }),
    dismissVoiceJob: vi.fn(async () => null),
  };
  const batch = draft();
  const save = () =>
    saveBatch(
      host,
      batch,
      () => {},
      () => null,
    );
  return { host, batch, save };
}

describe("listen handoff and save journal", () => {
  it("accepts one ordered batch only after transfer and preserves manual edits on redelivery", () => {
    const batch = draft();
    batch.rows[0].clip.transcript = "changed";
    expect(receiveBatch(batch, snapshot(), defaults, String)).toBe(batch);
    expect(batch.rows.map((r) => r.clip.transcript)).toEqual([
      "changed",
      "b text",
      "c text",
    ]);
    const extra = {
      ...snapshot(),
      ticket: "different",
      clips: [{ ...snapshot().clips[0], id: "mic", source_kind: "mic" }],
    };
    receiveBatch(batch, extra, defaults, String);
    receiveBatch(batch, extra, defaults, String);
    expect(batch.rows).toHaveLength(4);
    expect(batch.rows[0].clip.transcript).toBe("changed");
    expect(batch.rows[3].clip.confirmed).toBe(false);
    expect(batch.primary).toBe("c");
    expect(batch.active).toBe("mic");
    expect(() =>
      receiveBatch(null, { ...snapshot(), owner: "pending" }, defaults, String),
    ).toThrow();
    expect(
      receiveBatch(null, { ...snapshot(), clips: [] }, defaults, String),
    ).toBeNull();
  });
  it("shares the limit, edits and default across imports and capture", () => {
    const batch = draft();
    const file = { audio: "file", file_name: "take.wav", duration: 5 };
    appendTakes(batch, [file], defaults, String);
    expect(batch.rows.at(-1)?.clip.source_kind).toBe("file");
    expect(() =>
      appendTakes(batch, Array(5).fill(file), defaults, String),
    ).toThrow();
    expect(batch.rows).toHaveLength(4);
    removeTake(batch, batch.rows[2]);
    expect(batch.primary).toBe("a");
    removeTake(batch, batch.rows[2]);
    expect(batch.active).toBe("b");
  });
  it("requires a deliberate selection and never guesses between multiple remaining defaults", () => {
    const batch = draft();
    const [first, second, third] = batch.rows;
    setIncluded(batch, second, true);
    third.approve = true;
    setIncluded(batch, third, false);
    expect(third.approve).toBe(false);
    expect(batch.primary).toBe("");
    expect(canSave(batch)).toBe(false);
    setIncluded(batch, second, false);
    expect(batch.primary).toBe("a");
    expect(canSave(batch)).toBe(true);
    first.clip.rights = false;
    setIncluded(batch, first, true);
    expect(first.include).toBe(false);
    expect(batch.primary).toBe("");
    expect(canSave(batch)).toBe(false);
  });
  it("validates the trimmed label against host character and control limits", () => {
    expect(validLabel("  ")).toBe(false);
    expect(validLabel("one\ttwo")).toBe(false);
    expect(validLabel("声".repeat(60))).toBe(true);
    expect(validLabel("声".repeat(61))).toBe(false);
    const batch = draft();
    batch.rows[0].label = "one\ttwo";
    expect(canSave(batch)).toBe(false);
  });
  it("locks selection before waiting for playback to stop", async () => {
    const { host, batch } = fixture();
    const stop = vi.fn(async () => {});
    const save = () =>
      saveBatch(
        host,
        batch,
        () => {},
        () => null,
        stop,
      );
    const pending = save();
    setIncluded(batch, batch.rows[1], true);
    expect(batch.rows[1].include).toBe(false);
    await Promise.all([pending, save()]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(host.saveVoiceCandidate).toHaveBeenCalledTimes(1);
  });
  it("rejects delayed writes after switching takes or replacing an edit with the same ID", () => {
    const batch = draft();
    const row = batch.rows[0];
    const late = changeAudio(row, { ...row.clip.selected, audio: "late" });
    batch.active = "b";
    expect(replaceActiveRow(batch, row, late)).toBe(false);
    batch.active = "a";
    const manual = { ...row, clip: { ...row.clip, transcript: "manual" } };
    expect(replaceActiveRow(batch, row, manual)).toBe(true);
    expect(replaceActiveRow(batch, row, late)).toBe(false);
    expect(batch.rows[0]).toBe(manual);
  });
  it("invalidates review, permission and selection on edit and undo", () => {
    const batch = draft();
    const first = batch.rows[0];
    first.clip.played = true;
    const edited = changeAudio(first, {
      ...first.clip.selected,
      audio: "trimmed",
    });
    expect(edited).toMatchObject({
      include: false,
      previewStale: true,
      clip: {
        confirmed: false,
        rights: false,
        transcript: "",
        previous_text: "a text",
        played: false,
      },
    });
    edited.clip.transcript = "automatic transcription";
    const undo = changeAudio(edited, first.clip.original, true);
    expect(undo.clip.previous_text).toBe("a text");
    expect(undo.clip.confirmed).toBe(false);
    batch.rows[0] = { ...undo, include: true };
    expect(canSave(batch)).toBe(false);
    batch.rows[0].include = false;
    expect(canSave(batch)).toBe(true);
    batch.rows[2].clip.rights = false;
    expect(canSave(batch)).toBe(false);
  });
  it("creates only the default voice and adds just the selected remaining takes in order", async () => {
    const { batch, host, save } = fixture();
    await Promise.all([save(), save()]);
    await save();
    expect(
      host.createVoiceReferenceCandidate.mock.calls.map((c) => [c[2], c[5]]),
    ).toEqual([
      ["c", "c text"],
      ["a", "a text"],
    ]);
    expect(host.saveVoiceCandidate).toHaveBeenCalledExactlyOnceWith(
      "candidate-c",
      "project",
      null,
    );
    expect(host.editReferenceSet).toHaveBeenCalledExactlyOnceWith(
      "voice",
      0,
      expect.any(String),
      { type: "add", candidate: "candidate-a", label: "1", parent: null },
    );
    expect(batch.plan?.items.every((i) => i.saved)).toBe(true);
    await releaseBatch(host, batch);
    expect(host.discardVoiceReferenceAudio.mock.calls.flat()).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(host.discardVoiceCandidate.mock.calls.flat()).toEqual([
      "candidate-a",
      "candidate-c",
    ]);
  });
  it("confirms a heard version only on explicit approval, replaying confirmation independently", async () => {
    const { batch, host, save } = fixture();
    batch.rows[2].clip.played = true;
    batch.rows[2].approve = true;
    batch.rows[0].clip.played = true;
    host.editReferenceSet.mockRejectedValueOnce("lost reply");
    await save();
    expect(batch.plan?.items[0].saved).toBe(true);
    await save();
    const changes = host.editReferenceSet.mock.calls;
    expect(changes[0]).toEqual(changes[1]);
    expect(changes.map((call) => call[3])).toEqual([
      { type: "confirm", version: "base", candidate: "candidate-c" },
      { type: "confirm", version: "base", candidate: "candidate-c" },
      { type: "add", candidate: "candidate-a", label: "1", parent: null },
    ]);
    expect(host.saveVoiceCandidate).toHaveBeenCalledTimes(1);
    expect(changes[2][1]).toBe(1);
  });
  it("replays lost creation, library and version receipts without consuming another handle", async () => {
    const { batch, host, save } = fixture();
    host.createVoiceReferenceCandidate.mockRejectedValueOnce("lost reply");
    host.saveVoiceCandidate.mockRejectedValueOnce("lost reply");
    host.editReferenceSet.mockRejectedValueOnce("lost reply");
    await save();
    await save();
    await save();
    expect(batch.plan?.items.map((i) => !!i.saved)).toEqual([true, false]);
    await save();
    for (const fn of [
      host.createVoiceReferenceCandidate,
      host.saveVoiceCandidate,
      host.editReferenceSet,
    ]) {
      expect(fn.mock.calls[0]).toEqual(fn.mock.calls[1]);
    }
    expect(host.createVoiceReferenceCandidate).toHaveBeenCalledTimes(3);
    expect(batch.plan?.items.every((i) => i.saved)).toBe(true);
  });
  it("frees preview candidates before creation and rotates only a definitively rejected key", async () => {
    const { batch, host, save } = fixture();
    batch.rows[1].clip.candidate = "review-b";
    host.createVoiceReferenceCandidate
      .mockResolvedValueOnce("candidate-c")
      .mockRejectedValueOnce(
        "candidate budget exceeded; discard a candidate first",
      );
    await save();
    expect(host.discardVoiceCandidate).toHaveBeenCalledWith("review-b");
    expect(host.discardVoiceCandidate.mock.invocationCallOrder[0]).toBeLessThan(
      host.createVoiceReferenceCandidate.mock.invocationCallOrder[0],
    );
    expect(batch.plan?.failed).toBe("capacity");
    await save();
    const calls = host.createVoiceReferenceCandidate.mock.calls;
    expect(calls.map((call) => call[2])).toEqual(["c", "a", "a"]);
    expect(calls[1][1]).not.toEqual(calls[2][1]);
    expect(host.saveVoiceCandidate).toHaveBeenCalledTimes(1);
    expect(batch.plan?.items.every((item) => item.saved)).toBe(true);
  });
  it("keeps a saved version when the host rejects stale playback evidence", async () => {
    const { batch, host, save } = fixture();
    batch.rows[2].clip.played = true;
    batch.rows[2].approve = true;
    host.editReferenceSet.mockRejectedValueOnce("unheard");
    await save();
    expect(batch.plan?.unheard).toBe(true);
    expect(batch.plan?.items.every((item) => item.saved && !item.approve)).toBe(
      true,
    );
    await save();
    expect(host.saveVoiceCandidate).toHaveBeenCalledTimes(1);
    expect(host.editReferenceSet).toHaveBeenCalledTimes(2);
  });
  it("skips only the duplicate after explicit consent and releases its candidate before continuing", async () => {
    const { host, batch, save } = fixture();
    setIncluded(batch, batch.rows[1], true);
    host.editReferenceSet.mockRejectedValueOnce("duplicate");
    await save();
    expect(batch.plan?.failed).toBe("duplicate");
    expect(batch.plan?.items[1].skipped).toBeFalsy();
    skipDuplicate(batch);
    await save();
    expect(batch.plan?.items[1].skipped).toBe(true);
    expect(batch.plan?.items[2].saved).toBe(true);
    expect(host.discardVoiceCandidate.mock.invocationCallOrder[0]).toBeLessThan(
      host.createVoiceReferenceCandidate.mock.invocationCallOrder[2],
    );
    expect(host.saveVoiceCandidate).toHaveBeenCalledTimes(1);
  });
  it("keeps earlier receipts after a conflict, then rebases only the uncommitted addition after review", async () => {
    const { batch, host, save } = fixture();
    batch.rows[1].include = true;
    host.editReferenceSet
      .mockResolvedValueOnce({ ...(await host.referenceSet()), revision: 1 })
      .mockRejectedValueOnce("conflict");
    const latest = { ...(await host.referenceSet()), revision: 4 };
    host.referenceSet
      .mockResolvedValueOnce({ ...latest, revision: 0 })
      .mockResolvedValueOnce(latest);
    await save();
    expect(batch.plan?.conflictSet?.revision).toBe(4);
    expect(host.editReferenceSet).toHaveBeenCalledTimes(2);
    await save();
    expect(host.editReferenceSet.mock.calls.map((c) => c[1])).toEqual([
      0, 1, 4,
    ]);
    expect(host.saveVoiceCandidate).toHaveBeenCalledTimes(1);
    expect(host.createVoiceReferenceCandidate).toHaveBeenCalledTimes(3);
  });
});

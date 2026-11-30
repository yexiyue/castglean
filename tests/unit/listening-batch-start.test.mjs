import { afterEach, expect, it, vi } from "vitest";
import { commands } from "../../src/lib/bindings";
import { startListeningRange } from "../../src/lib/listening-batch-start";

afterEach(() => vi.restoreAllMocks());

it("keeps the frozen request after losing both the admission reply and its status", async () => {
  const start = vi.spyOn(commands, "listeningBatchStart")
    .mockRejectedValueOnce(new Error("transport")).mockResolvedValue({});
  vi.spyOn(commands, "listeningBatchStatus").mockRejectedValue(new Error("offline"));
  const range = { projectId: "book", firstChapterId: "one", count: 3, narrator: null, configuration: null };
  await expect(startListeningRange(range)).rejects.toThrow("offline");
  await startListeningRange({ ...range, configuration: { revision: 2 } });
  expect(start.mock.calls[1][0]).toEqual(start.mock.calls[0][0]);
  await startListeningRange(range);
  expect(start.mock.calls[2][0].requestId).not.toBe(start.mock.calls[0][0].requestId);
});

it("recovers a committed batch after a lost reply without starting another producer", async () => {
  const start = vi.spyOn(commands, "listeningBatchStart").mockRejectedValue(new Error("transport"));
  const status = vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue({ id: "accepted" });
  await startListeningRange({ projectId: "book", firstChapterId: "one", count: 2, configuration: null, narrator: null });
  expect(status).toHaveBeenCalledWith("book", start.mock.calls[0][0].requestId);
  expect(start).toHaveBeenCalledTimes(1);
});

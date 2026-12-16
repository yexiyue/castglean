import { afterEach, expect, it, vi } from "vitest";
import { commands } from "../../src/lib/bindings";
import { startListeningRange } from "../../src/lib/listening-batch-start";

afterEach(() => vi.restoreAllMocks());

function receipt(request) {
  return {
    projectId: request.projectId,
    id: request.requestId,
    mode: "multi_role",
    total: request.target.count ?? 1,
    chapters: [{ chapterId: request.firstChapterId }],
  };
}

it("keeps the frozen request after losing both the admission reply and its status", async () => {
  const start = vi.spyOn(commands, "listeningBatchStart")
    .mockRejectedValueOnce(new Error("transport")).mockImplementation(async request => receipt(request));
  vi.spyOn(commands, "listeningBatchStatus").mockRejectedValue(new Error("offline"));
  const range = { projectId: "book", firstChapterId: "one", target: {kind:"book_range", count: 3}, narrator: null, configuration: null };
  await expect(startListeningRange(range)).rejects.toThrow("offline");
  await startListeningRange({ ...range, configuration: { revision: 2 } });
  expect(start.mock.calls[1][0]).toEqual(start.mock.calls[0][0]);
  await startListeningRange(range);
  expect(start.mock.calls[2][0].requestId).not.toBe(start.mock.calls[0][0].requestId);
});

it("recovers a committed batch after a lost reply without starting another producer", async () => {
  const start = vi.spyOn(commands, "listeningBatchStart").mockRejectedValue(new Error("transport"));
  const status = vi.spyOn(commands, "listeningBatchStatus").mockImplementation(async (projectId,requestId) => receipt({projectId,requestId,firstChapterId:"one",target:{count:2}}));
  await startListeningRange({ projectId: "book", firstChapterId: "one", target: {kind:"book_range", count: 2}, configuration: null, narrator: null });
  expect(status).toHaveBeenCalledWith("book", start.mock.calls[0][0].requestId);
  expect(start).toHaveBeenCalledTimes(1);
});

it("coalesces simultaneous actions and releases a rejected admission for the updated model", async () => {
  const start = vi.spyOn(commands,"listeningBatchStart").mockRejectedValueOnce("busy")
    .mockImplementation(async request => receipt(request));
  vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(null);
  const input = { projectId:"book", firstChapterId:"one", target:{kind:"multi_role_chapter"}, narrator:null, configuration:null };
  const pending = startListeningRange(input);
  expect(startListeningRange(input)).toBe(pending);
  await expect(pending).rejects.toBe("busy");
  await startListeningRange({...input,configuration:{revision:3}});
  expect(start.mock.calls[1][0]).toMatchObject({configuration:{revision:3}});
  expect(start.mock.calls[1][0].requestId).not.toBe(start.mock.calls[0][0].requestId);
  expect(start).toHaveBeenCalledTimes(2);
});

it("does not replace an unconfirmed single chapter with a book range", async () => {
  const start = vi.spyOn(commands,"listeningBatchStart").mockRejectedValueOnce("transport")
    .mockImplementation(async request => receipt(request));
  vi.spyOn(commands, "listeningBatchStatus").mockRejectedValue("offline");
  const single = {projectId:"queue",firstChapterId:"A",target:{kind:"multi_role_chapter"},configuration:null,narrator:null};
  await expect(startListeningRange(single)).rejects.toBe("offline");
  await startListeningRange({...single,target:{kind:"book_range",count:2}});
  await startListeningRange(single);
  expect(start.mock.calls[2][0]).toEqual(start.mock.calls[0][0]);
  expect(start.mock.calls[1][0].requestId).not.toBe(start.mock.calls[0][0].requestId);
});

it.each([{id:"other"}, {projectId:"elsewhere"}, {chapters:[{chapterId:"another"}]}, {mode:"narrator"}, {total:3}])("ignores an unrelated receipt and reconciles by the same request id %o", async mismatch => {
  const start = vi.spyOn(commands, "listeningBatchStart")
    .mockImplementationOnce(async request => ({...receipt(request), ...mismatch}))
    .mockImplementation(async request => receipt(request));
  const input = {projectId:"reconcile",firstChapterId:"here",target:{kind:"multi_role_chapter"},configuration:null,narrator:null};
  await expect(startListeningRange(input)).rejects.toThrow("Unexpected listening receipt");
  await startListeningRange(input);
  expect(start.mock.calls[1][0].requestId).toBe(start.mock.calls[0][0].requestId);
});

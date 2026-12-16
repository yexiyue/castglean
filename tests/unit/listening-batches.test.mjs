import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commands, events } from "../../src/lib/bindings";
import { pauseChapterPlayback } from "../../src/lib/chapter-playback";
import {
  acceptListeningRequest,
  listeningBatchSource,
  onListeningRequest,
  reserveListeningRequest,
} from "../../src/lib/listening-batches";

const cleanups = [];
let changed, requested;
const batch = (stage, id="receipt") => ({
  projectId:"p", id, mode:"multi_role", total:1, status:"running",
  chapters:[{chapterId:"A",stage}],
});
const tick = async () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(events.listeningBatchChanged, "listen").mockImplementation(async handler => {
    changed = (projectId="p",batchId="receipt") => handler({payload:{projectId,batchId}});
    return vi.fn();
  });
  vi.spyOn(events.listeningBatchRequested, "listen").mockImplementation(async handler => {
    requested = (payload) => handler({payload});
    return vi.fn();
  });
});
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("shares scoped reads, ignores old replies and keeps the last committed cast on an offline read", async () => {
  const read = vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(batch("casting"));
  const first = listeningBatchSource("p","receipt");
  const second = listeningBatchSource("p","receipt");
  const listener = vi.fn();
  cleanups.push(first.subscribe(listener),second.subscribe(vi.fn()));
  await tick();
  expect(first.snapshot()).toBe(second.snapshot());
  expect(first.snapshot().prepared).toBeNull();
  const initial = read.mock.calls.length;
  changed("other"); changed("p","other");
  expect(read).toHaveBeenCalledTimes(initial);
  let release;
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  changed();
  read.mockResolvedValue(batch("waiting_for_audio"));
  changed();
  await tick();
  const committed = first.snapshot();
  expect(committed.prepared).toBeTruthy();
  release(batch("analyzing"));
  await tick();
  expect(second.snapshot()).toBe(committed);
  read.mockRejectedValueOnce("offline");
  await second.refresh();
  expect(first.snapshot().failed).toBe(true);
  expect(first.snapshot().batch).toEqual(committed.batch);
  read.mockResolvedValue(batch("generating"));
  await vi.advanceTimersByTimeAsync(1100);
  expect(first.snapshot().failed).toBe(false);
  expect(first.snapshot().prepared).toBe(committed.prepared);
  expect(read).toHaveBeenCalledTimes(initial+4);
});

it("a recovered snapshot or repeated checkpoint never plays, and event and reply grant only one start", async () => {
  vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(batch("completed","B"));
  const play = vi.fn();
  const query = listeningBatchSource("p", null);
  cleanups.push(onListeningRequest(play),query.subscribe(vi.fn()));
  await tick();
  const receipt = {projectId:"p",batchId:"B"};
  changed("p","B");
  await tick();
  expect(play).not.toHaveBeenCalled();
  requested(receipt);
  acceptListeningRequest(receipt);
  requested(receipt);
  changed("p","B");
  await tick();
  expect(play).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledWith(receipt);
});

it("a pause during submission wins over a delayed start event and its command reply", async () => {
  const play = vi.fn();
  const read = vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(batch("casting","delayed"));
  cleanups.push(onListeningRequest(play), listeningBatchSource("p",null).subscribe(vi.fn()));
  await tick();
  read.mockClear();
  const receipt = {projectId:"p",batchId:"delayed"};
  reserveListeningRequest(receipt.projectId, receipt.batchId);
  pauseChapterPlayback();
  requested(receipt);
  acceptListeningRequest(receipt);
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(play).not.toHaveBeenCalled();
});

it("an old read cannot update a replacement subscription after leaving the book", async () => {
  const read = vi.spyOn(commands,"listeningBatchStatus").mockResolvedValue(batch("checking"));
  const query = listeningBatchSource("p",null);
  const leave = query.subscribe(vi.fn());
  await tick();
  let release;
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  changed();
  leave();
  read.mockResolvedValue(batch("casting","fresh"));
  cleanups.push(query.subscribe(vi.fn()));
  await tick();
  release(batch("completed"));
  await tick();
  expect(query.snapshot().batch.id).toBe("fresh");
});

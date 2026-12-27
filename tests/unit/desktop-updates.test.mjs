import { expect, test, vi } from "vitest";

const host = vi.hoisted(() => ({ listen: vi.fn(), read: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../src/lib/bindings", () => ({
  commands: { desktopUpdateStatus: host.read },
  events: { desktopUpdateChanged: { listen: host.listen } },
}));
vi.mock("react", () => ({ useSyncExternalStore: (_subscribe, read) => read() }));

import {
  watchUpdates,
  useUpdate,
  useUpdatePhase,
  useUpdateIssue,
  retryUpdates,
} from "../../src/lib/desktop-updates";

const settle = () => new Promise((resolve) => setImmediate(resolve));
test("only the active subscriber accepts revisions and a late failed read cannot hide a newer event", async () => {
  const stops = [vi.fn(), vi.fn(), vi.fn()];
  const listeners = [];
  let finishOld;
  host.listen
    .mockImplementationOnce((callback) => {
      listeners.push(callback);
      return new Promise((resolve) => {
        finishOld = () => resolve(stops[0]);
      });
    })
    .mockImplementation(async (callback) => {
      listeners.push(callback);
      return stops[listeners.length - 1];
    });
  let rejectRead;
  host.read.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectRead = reject;
      }),
  );
  const first = watchUpdates();
  first();
  const stop = watchUpdates();
  finishOld();
  await settle();
  expect(stops[0]).toHaveBeenCalledOnce();
  listeners[1]({ payload: { status: "downloading", revision: 8, received: 8192 } });
  listeners[1]({ payload: { status: "available", revision: 6 } });
  listeners[0]({ payload: { status: "failed", revision: 21 } });
  rejectRead(new Error("lost response"));
  await settle();
  expect(useUpdate().received).toBe(8192);
  expect(useUpdateIssue()).toBeNull();
  host.read.mockResolvedValueOnce({ status: "ready", revision: 9 });
  retryUpdates();
  await settle();
  expect(stops[1]).toHaveBeenCalledOnce();
  expect(useUpdatePhase()).toBe("ready");
  stop();
  expect(stops[2]).toHaveBeenCalledOnce();
  listeners[2]({ payload: { status: "installing", revision: 10 } });
  expect(useUpdatePhase()).toBe("ready");
});

import assert from "node:assert/strict";
import { test } from "vitest";
import { mergeVoiceTransfers, voiceImportOutcome, voiceImportSettled } from "../../src/lib/voices.ts";

const task = (overrides = {}) => ({
  id: 1,
  sequence: 1,
  kind: "Import",
  state: "Completed",
  stage: "Completed",
  completed: 2,
  total: 2,
  bytes: 1,
  preview: null,
  error: null,
  filename: null,
  items: [],
  ...overrides,
});
const item = (status, error = null) => ({
  entry: 1,
  name: "山风",
  status,
  local_id: "voice",
  files: [],
  error,
});

test("a settled import has nothing left for the user to handle", () => {
  assert.equal(
    voiceImportSettled(
      task({ items: [item("Imported"), item("AlreadyPresent"), item("Skipped")] }),
    ),
    true,
  );
  for (const status of ["Failed", "Cancelled", "NotAttempted"])
    assert.equal(
      voiceImportSettled(task({ items: [item("Imported"), item(status)] })),
      false,
      status,
    );
});

test("only a finished import without an error counts as settled", () => {
  assert.equal(
    voiceImportSettled(task({ state: "Running", items: [item("Imported")] })),
    false,
  );
  assert.equal(
    voiceImportSettled(
      task({ items: [item("Imported", { code: "Unavailable", input_index: null })] }),
    ),
    false,
  );
  assert.equal(
    voiceImportSettled(task({ error: { code: "Unavailable", input_index: null } })),
    false,
  );
  assert.equal(
    voiceImportSettled(task({ kind: "Inspect", items: [item("Imported")] })),
    false,
  );
  assert.equal(
    voiceImportSettled(task({ kind: "Export", items: [item("Imported")] })),
    false,
  );
});

test("outcome counts every bucket and only counts what needs attention as unfinished", () => {
  const outcome = voiceImportOutcome(
    task({
      items: [
        item("Imported"),
        item("AlreadyPresent"),
        item("Skipped"),
        item("Failed"),
        item("Cancelled"),
        item("NotAttempted"),
      ],
    }),
  );
  assert.deepEqual(outcome.counts, {
    Imported: 1,
    AlreadyPresent: 1,
    Skipped: 1,
    Failed: 1,
    Cancelled: 1,
    NotAttempted: 1,
  });
  assert.equal(outcome.unfinished, 3);
  assert.equal(outcome.settled, false);
  const skipped = voiceImportOutcome(task({ items: [item("Skipped"), item("Skipped")] }));
  assert.equal(skipped.unfinished, 0);
  assert.equal(skipped.settled, true);
});

test("a delayed snapshot cannot replay an import receipt or restore dismissed tasks", () => {
  const known = new Map();
  const dismissed = new Set();
  const running = task({state:"Running"});
  const done = task({sequence:2, items:[item("Imported")]});
  const apply = (updates, primed = true) => mergeVoiceTransfers(known, updates, dismissed, primed);
  assert.deepEqual(apply([running], false), []);
  assert.deepEqual(apply([done]), [{id:1, imported:1, present:0}]);
  assert.deepEqual(apply([running,done,{...done, sequence:3}]), []);
  assert.equal(known.get(1).sequence,3);
  dismissed.add(1);
  known.clear();
  assert.deepEqual(apply([done]), []);
  assert.equal(known.size,0);
  assert.deepEqual(apply([{...done,id:2}],false), []);
});

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { board, charts, project, owner, events } from "./dashboard.mjs";
import { plan } from "./dashboard-plan.mjs";

test("creation, readback, conflicting changes and isolated rollback", () => {
  const registry = { project, owner, series: [] };
  const inventory = { project, boards: [{ name: "other", id: 10, tags: [] }], insights: [] };
  const before = structuredClone(inventory);
  assert.deepEqual(plan(registry, inventory), ["create", "U1", "U2", "U3", "U4"]);
  registry.id = 11;
  inventory.boards.push({ ...board, id: 11 });
  for (const { key, config } of charts) {
    const id = inventory.insights.length + 100;
    registry.series.push({ id, key, short: key, tile: id + 10 });
    inventory.insights.push({
      ...config,
      id,
      short_id: key,
      dashboard_tiles: [{ id: id + 10, dashboard_id: 11 }],
    });
  }
  assert.deepEqual(plan(registry, inventory), []);
  assert.throws(() => plan({ ...registry, project: 999 }, inventory));
  const [first] = inventory.insights;
  first.dashboard_tiles.push({ id: 1, dashboard_id: 10 });
  assert.throws(() => plan(registry, inventory));
  first.dashboard_tiles.pop();
  first.description = "edited";
  assert.throws(() => plan(registry, inventory));
  inventory.insights = inventory.insights.filter(
    (i) => !registry.series.some((s) => s.id === i.id),
  );
  inventory.boards = inventory.boards.filter((b) => b.id !== registry.id);
  assert.deepEqual(inventory, before);
});

// Only literal SELECT rows in the query, never captured events.
const paths = {
  A: [
    "available",
    "viewed",
    "download_started",
    "failed",
    "download_started",
    "download_completed",
    "install_started",
    "succeeded",
  ],
  B: ["available", "viewed", "download_started", "download_completed", "deferred"],
  C: ["available", "viewed", "download_started", "download_completed", "install_started"],
  D: ["available"],
};
const literals = Object.entries(paths)
  .flatMap(([id, sequence]) =>
    sequence.map(
      (event, i) =>
        `SELECT '${id}' AS inst,now()-interval ${id === "D" ? 1 : 10} day+interval ${i} minute AS ts,'desktop_update_${event}' AS ev,'macos' AS platform,'1' AS src,'2' AS dst,'transfer' AS origin,'network' AS why`,
    ),
  )
  .join(" UNION ALL ");
function evaluate(chart, data = literals) {
  const sql = charts[chart].config.query.source.query.replace(events, data);
  assert.doesNotMatch(sql, /FROM events/i);
  return JSON.parse(execFileSync("hog", ["query", "run", sql], { encoding: "utf8" })).rows;
}
test("seven day funnel and retry denominators on literal HogQL rows", {
  skip: !process.env.CHECK_HOGQL,
}, () => {
  const [row] = evaluate(1);
  assert.deepEqual(
    [3, 4, 6, 8, 10, 12, 15, 16, 17].map((i) => row[i]),
    [3, 3, 3, 3, 2, 1, 1, 1, 0],
  );
  const failures = evaluate(2);
  assert.deepEqual(failures.find((r) => r[3] === "下载").slice(4, 7), [3, 1, 33.3]);
  assert.deepEqual(failures.find((r) => r[3] === "安装").slice(4, 7), [2, 0, 0]);
  assert.deepEqual(evaluate(3)[0].slice(3), [1, 7, 7, 2, 0, 1]);
});

test("window boundaries, missing steps, unordered arrivals and different targets", {
  skip: !process.env.CHECK_HOGQL,
}, () => {
  const data = [
    ["1", "succeeded", 1],
    ["1", "available", 0],
    ["1", "available", 2],
    ["1", "succeeded", 3],
    ["2", "available", 0],
    ["2", "succeeded", 168],
    ["3", "succeeded", -1],
    ["3", "available", 0],
    ["4", "available", 0],
    ["4", "viewed", 0],
    ["4", "download_started", 0],
  ]
    .map(
      ([dst, ev, h]) =>
        `SELECT 'test' AS inst, now()-interval ${240 - h} hour AS ts,'desktop_update_${ev}' AS ev,'macos' AS platform,'0' AS src,'${dst}' AS dst,'transfer' AS origin,'network' AS why`,
    )
    .join(" UNION ALL ");
  const byTarget = (rows) => Object.fromEntries(rows.map((row) => [row[2], row]));
  const f = byTarget(evaluate(1, data));
  assert.equal(f[1][17], 1);
  assert.equal(f[2][17], 0);
  assert.equal(f[4][6], 1);
  assert.equal(f[4][12], 0);
  const d = byTarget(evaluate(3, data));
  assert.deepEqual(d[1].slice(3, 6), [1, 60, 60]);
  assert.deepEqual(d[2].slice(3, 6), [0, null, null]);
  assert.equal(d[3][7], 1);
});

test("latest launch per installation per day and ambiguous ties", {
  skip: !process.env.CHECK_HOGQL,
}, () => {
  const rows = [
    ["a", "1", 0],
    ["a", "2", 1],
    ["b", "1", 0],
    ["b", "2", 0],
  ]
    .map(
      ([id, v, m]) =>
        `SELECT '${id}' AS inst,toDateTime('2026-10-15 09:00:00')+interval ${m} minute AS ts,'${v}' AS ver`,
    )
    .join(" UNION ALL ");
  const query = charts[0].config.query.source.query
    .replace(
      /SELECT distinct_id[\s\S]*?max\(timestamp\)/,
      "SELECT *,toDate(ts,'Asia/Shanghai') AS day, max(ts)",
    )
    .replace(/FROM events[\s\S]*?DAY\),/, `FROM (${rows})),`);
  assert.doesNotMatch(query, /FROM events/i);
  const result = JSON.parse(execFileSync("hog", ["query", "run", query], { encoding: "utf8" }));
  assert.deepEqual(result.rows.map((r) => r.slice(1)).sort(), [
    ["2", 1, 50],
    ["unknown", 1, 50],
  ]);
});

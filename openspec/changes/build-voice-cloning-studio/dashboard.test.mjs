import assert from "node:assert/strict";
import test from "node:test";
import { dashboard, diagnostics, insightQuery } from "./dashboard.mjs";
import { dashboardPlan, dashboardRollbackPlan } from "./dashboard-plan.mjs";

test("only the four core rates enter the default plan", () => {
  assert.equal(dashboard.version, 4);
  assert.equal(dashboard.draft, false);
  assert.deepEqual(dashboard.charts.map(c => c.key), ["L1", "L2", "L3", "L4"]);
  assert.deepEqual(dashboard.charts.map(c => c.measurement.cohortHours), [24, 24, 24, 168]);
  for (const chart of dashboard.charts) {
    assert.equal(chart.queries.length, 1);
    assert.match(chart.queries[0].source.query, /AS converted_rate/);
    const table = insightQuery(chart.queries[0].source);
    assert.equal(table.tableSettings.columns[1].settings.formatting.style, "percent");
    assert.equal(table.tableSettings.columns.some(c => c.column === "cohort_reopened"), chart.key === "L4");
  }
  assert.equal(diagnostics.charts.flatMap(c => c.queries).length, 41);
});

test("13 stable keys and no project mutations", () => {
  assert.deepEqual(
    diagnostics.charts.map((c) => c.key),
    [
      "A1",
      "A2",
      "F1",
      "F2",
      "F3",
      "F4",
      "F5",
      "K1",
      "Q1",
      "Q2",
      "M1",
      "M2",
      "D1",
    ],
  );
  assert.equal(diagnostics.draft, true);
  assert.deepEqual(diagnostics.protectedDashboards, [2558194, 2562172]);
  assert.equal(diagnostics.project, 844644);
  for (const { queries, measurement } of diagnostics.charts) {
    assert.ok(measurement.unit && measurement.denominator);
    assert.equal(measurement.lookbackDays, 30);
    assert.equal(measurement.timezone, "Asia/Shanghai");
    assert.ok(measurement.versionFilter);
    for (const row of queries) {
      assert.ok(row.properties.includes("analytics_schema"));
      if (row.series === "paired") {
        // Source overlap intentionally includes every supported clone event.
        assert.deepEqual(row.events, []);
        assert.deepEqual(row.properties, ["analytics_schema", "clone_schema", "source"]);
      } else assert.ok(row.events.length);
    }
    assert.ok(queries.length);
    for (const { source } of queries) {
      assert.match(source.query, /properties.analytics_schema = 2/);
      assert.doesNotMatch(
        source.query,
        /properties\.(audio|file_name|transcript|voice_id|project_id|install_id|fingerprint|session|run_id|unit_index|media_id)|\b(undefined|INSERT|UPDATE|DELETE)\b/,
      );
    }
  }
});
test("direct save does not require an audition, model or blind preference", () => {
  const q = diagnostics.charts
    .find((c) => c.key === "F4")
    .queries.find((s) => s.series === "direct").source.query;
  assert.match(q, /save_path = 'direct'/);
  assert.doesNotMatch(q, /preview|blind|model/);
});
test("K1 counts mature installations, independent of intermediate steps", () => {
  const q = diagnostics.charts.find((c) => c.key === "K1").queries[0].source
    .query;
  assert.match(q, /first_in_cohort = true/);
  assert.doesNotMatch(q, /voice_clone_applied|voice_clone_synthesis_completed/);
  assert.match(q, /timestamp < t0 \+ INTERVAL 168 HOUR/);
  assert.match(q, /t0 \+ INTERVAL 168 HOUR <= now/);
  assert.match(q, /min\(timestamp\) OVER \(PARTITION BY distinct_id\)/);
  assert.match(q, /properties\.cohort_reopened/);
  assert.match(q, /timestamp < next_start/);
  for (const scope of ["first", "any"]) {
    for (const metric of ["play", "five", "returned", "cross_book", "cross_chapter"]) {
      const key = scope + "_" + metric;
      assert.ok(q.includes(" AS " + key + "_installs"));
      assert.ok(q.includes(" AS " + key + "_rate"));
    }
  }
  assert.doesNotMatch(q, /dateDiff|day_bucket|voice_clone_preview|event = 'listening_/);
});

test("field dependencies respect host receipts and draft-only denominators", () => {
  const query = (key, series) => diagnostics.charts.find((c) => c.key === key)
    .queries.find((q) => q.series === series);
  for (const [key, series] of [["F5", "steps"], ["K1", "cohorts"], ["D1", "cohorts"]]) {
    const row = query(key, series);
    for (const field of ["source", "backend", "kind", "first_in_cohort", "cohort_reopened"])
      assert.ok(row.properties.includes(field));
    assert.match(row.source.query, /properties.source = 'rust_host'/);
  }
  const receipts = query("D1", "save_fields");
  assert.deepEqual(receipts.events, ["voice_created"]);
  for (const field of ["quality", "selected_model", "first_attempt_accepted", "retry_bucket", "rerecord_bucket"])
    assert.ok(receipts.properties.includes(field));
  assert.deepEqual(query("Q1", "rerecords").events, ["voice_clone_attempt_ended"]);
  assert.ok(query("Q1", "rerecords").properties.includes("rerecord_bucket"));
  assert.ok(!query("Q1", "rerecords").properties.includes("retry_bucket"));
  assert.deepEqual(query("Q1", "restarts").events, ["voice_recording_restarted"]);
  assert.ok(!query("Q1", "restarts").properties.includes("retry_bucket"));
  assert.deepEqual(query("D1", "coverage").events, ["voice_clone_attribution_checked"]);
  for (const [key, series] of [["Q1", "recommendations"], ["Q2", "attempts"], ["M2", "attempts"]])
    assert.deepEqual(query(key, series).events, ["voice_clone_attempt_ended"]);
});

function initialState() {
  const registry = {
    project: dashboard.project,
    dashboardId: null,
    series: [],
  };
  const inventory = {
    project: dashboard.project,
    dashboards: dashboard.protectedDashboards.map((id) => ({ id })),
    insights: [],
  };
  return { registry, inventory };
}
function simulateInitialPlan() {
  const { registry, inventory } = initialState();
  const { actions, version } = dashboardPlan(registry, inventory);
  const id = 100;
  registry.dashboardId = id;
  registry.version = version;
  inventory.dashboards.push({ ...actions[0].after, id, layout: [] });
  for (const item of actions.slice(1)) {
    const record = { id: inventory.insights.length + 1, key: item.key };
    registry.series.push(record);
    inventory.insights.push({
      ...record,
      owner: item.owner,
      dashboardIds: [id],
      config: structuredClone(item.after),
    });
  }
  return { registry, inventory };
}
test("second local comparison is empty; drift has one reversible change", () => {
  const { registry, inventory } = simulateInitialPlan();
  const before = structuredClone(inventory);
  assert.deepEqual(dashboardPlan(registry, inventory).actions, []);
  assert.deepEqual(inventory, before);
  inventory.insights[0].config.name = "older";
  const { actions } = dashboardPlan(registry, inventory);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].before.name, "older");
  assert.deepEqual(actions[0].after, before.insights[0].config);
  inventory.insights[0].config.name = "changed again";
  assert.equal(actions[0].before.name, "older");
});
test("reject stale, unowned, protected, duplicated or shared records", () => {
  for (const change of [
    ({ registry: r }) => r.project++,
    ({ registry: r }) => r.version++,
    ({ inventory: i }) => i.project++,
    ({ inventory: i }) => i.dashboards.shift(),
    ({ inventory: i }) => (i.insights[0].project = 1),
    ({ inventory: i }) => (i.insights[0].dashboardIds = ["100"]),
    ({ inventory: i }) => i.insights.push({ ...i.insights[0], id: "1" }),
    ({ registry: r }) => (r.dashboardId = dashboard.protectedDashboards[0]),
    ({ registry: r }) => r.series.push(r.series[0]),
    ({ registry: r }) => r.series.pop(),
    ({ registry: r }) => (r.dashboardId = null),
    ({ inventory: i }) => i.insights[0].dashboardIds.push(3),
    ({ inventory: i }) => (i.insights[0].owner = "unrelated"),
    ({ inventory: i }) => (i.dashboards.at(-1).owner = "unrelated"),
    ({ inventory: i }) => i.dashboards.at(-1).version++,
    ({ inventory: i }) => (i.insights[0].key = "K1/unknown"),
    ({ inventory: i }) => i.insights[0].config.version++,
    ({ inventory: i }) =>
      i.dashboards.push({ ...i.dashboards.at(-1), id: 101 }),
  ]) {
    const state = simulateInitialPlan();
    change(state);
    assert.throws(() => dashboardPlan(state.registry, state.inventory));
  }
});

test("local rollback of initial definitions only detaches registered exclusive series", () => {
  const before = initialState();
  const deployed = simulateInitialPlan();
  const current = structuredClone(deployed);
  const plan = dashboardRollbackPlan(before, deployed, current);
  assert.equal(plan.actions.length, dashboard.charts.flatMap((c) => c.queries).length);
  for (const action of plan.actions) {
    assert.equal(action.action, "detach_series");
    assert.equal(action.dashboardId, deployed.registry.dashboardId);
    assert.ok(deployed.registry.series.some((row) => row.id === action.id && row.key === action.key));
  }
  assert.deepEqual(current, deployed);
  assert.deepEqual(current.inventory.dashboards.slice(0, 2), before.inventory.dashboards);
});

test("upgrade, second comparison, then restore only changed definitions and original layout", () => {
  const deployed = simulateInitialPlan();
  const before = structuredClone(deployed);
  before.registry.version--;
  before.inventory.dashboards.at(-1).version--;
  before.inventory.insights[0].config.name = "previous";
  before.inventory.insights[0].config.version--;
  const added = before.registry.series.pop();
  before.inventory.insights.pop();
  deployed.inventory.dashboards.at(-1).layout.push({ id: added.id, x: 1 });
  const { actions } = dashboardPlan(before.registry, before.inventory);
  assert.deepEqual(actions.map((a) => a.action), ["update_version", "update_series", "create_series"]);
  assert.deepEqual(dashboardPlan(deployed.registry, deployed.inventory).actions, []);
  const current = structuredClone(deployed);
  const rollback = dashboardRollbackPlan(before, deployed, current);
  assert.deepEqual(rollback.actions.map((a) => a.action), [
    "detach_series", "update_series", "update_version", "restore_layout",
  ]);
  assert.equal(rollback.actions[0].id, added.id);
  assert.deepEqual(rollback.actions[1].after, before.inventory.insights[0].config);
  assert.deepEqual(rollback.actions[2].after, before.registry.version);
  assert.deepEqual(rollback.actions[3].after, []);
  assert.deepEqual(current, deployed);
});

test("rollback refuses shared, replaced, changed or incompletely inventoried targets", () => {
  const deployed = simulateInitialPlan();
  for (const change of [
    ({ inventory: i }) => i.insights[0].dashboardIds.push(dashboard.protectedDashboards[0]),
    ({ inventory: i }) => i.dashboards.at(-1).layout.push({ x: 2 }),
    ({ inventory: i }) => (i.insights[0].config.name = "concurrent"),
    ({ inventory: i }) => (i.insights[0].owner = "another"),
    ({ registry: r, inventory: i }) => (r.series[0].id = i.insights[0].id = 567),
    ({ registry: r, inventory: i }) => { r.series.pop(); i.insights.pop(); },
  ]) {
    const current = structuredClone(deployed);
    change(current);
    assert.throws(() => dashboardRollbackPlan(initialState(), deployed, current));
  }
});

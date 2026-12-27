import test from "node:test";
import assert from "node:assert/strict";
import { preflight } from "./dashboard-preflight.mjs";
import { dashboard } from "./dashboard.mjs";

function stub() {
  const state = {
    projects: [dashboard.project, dashboard.project],
    boards: dashboard.protectedDashboards.map((id) => ({
      id,
      name: "private",
    })),
    rows: [
      { id: 1, name: "private", dashboards: dashboard.protectedDashboards },
    ],
    checked: [],
  };
  state.call = (args, query) => {
    if (args.join(" ") === "auth status")
      return { projectId: state.projects.shift(), ignored: "private" };
    if (args.join(" ") === "query check -") {
      assert.ok(query.startsWith("SELECT") || query.startsWith("WITH"));
      state.checked.push(query);
      return { isValid: !state.invalid, errors: [] };
    }
    const [api, action, tool, options] = args;
    assert.deepEqual(args.slice(4), ["--project-id", String(dashboard.project)]);
    assert.equal(api + " " + action, "api call");
    assert.ok(["insights-list", "dashboards-get-all"].includes(tool));
    const { offset } = JSON.parse(options);
    const all = tool === "insights-list" ? state.rows : state.boards;
    return {
      count: all.length,
      results: [all[offset]],
      next: !state.truncated && all.length > offset + 1,
    };
  };
  return state;
}

test("read-only first installation preview limits output to the desired config", () => {
  const state = stub();
  const report = preflight(state.call, true);
  assert.equal(report.plan.actions.length, 1 + state.checked.length);
  assert.equal(
    report.queriesChecked,
    dashboard.charts.flatMap((c) => c.queries).length,
  );
  assert.equal(report.protectedDashboards[1].linkedInsights, 1);
  assert.ok(!JSON.stringify(report).includes("private"));
  assert.equal(preflight(stub().call).queriesChecked, 0);
});

test("stop on drift, incomplete inventory, duplicate ownership or rejected syntax", () => {
  for (const change of [
    (s) => {
      s.projects[0]++;
    },
    (s) => {
      s.projects[1]++;
    },
    (s) => {
      s.truncated = true;
    },
    (s) => {
      s.rows[0].tags = ["castglean/build-voice-cloning-studio"];
    },
    (s) => {
      s.rows[0].name = "克隆入口使用率";
    },
    (s) => {
      s.boards[0].name = dashboard.name;
    },
    (s) => {
      s.invalid = true;
    },
  ]) {
    const state = stub();
    change(state);
    assert.throws(
      () => preflight(state.call, true),
      /当前项目|清单|已登记|已存在|校验失败/,
    );
  }
});

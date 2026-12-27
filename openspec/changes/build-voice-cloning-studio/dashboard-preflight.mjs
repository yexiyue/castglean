// Read-only check for the first installation. Never send events or create a dashboard.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { dashboard } from "./dashboard.mjs";
import { dashboardPlan } from "./dashboard-plan.mjs";

function read(args, input) {
  try {
    return JSON.parse(
      execFileSync("hog", ["--no-telemetry", "-o", "json", ...args], {
        input,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
  } catch {
    throw new Error("hog 只读检查失败，请核对当前项目、查询或访问权限");
  }
}

function projectId(call) {
  const { projectId } = call(["auth", "status"]);
  if (String(projectId) !== String(dashboard.project))
    throw new Error("当前项目不一致");
  return dashboard.project;
}

function inventory(call, tool) {
  const records = [];
  let expected;
  for (;;) {
    const params = { limit: 100, offset: records.length };
    if (tool === "insights-list") params.include_dashboards = true;
    const page = call([
      "api",
      "call",
      tool,
      JSON.stringify(params),
      "--project-id",
      String(dashboard.project),
    ]);
    expected ??= page.count;
    if (
      !Number.isSafeInteger(expected) ||
      page.count !== expected ||
      !Array.isArray(page.results)
    )
      throw new Error("清单总数不稳定");
    records.push(...page.results);
    if (!page.next) {
      if (records.length !== expected) throw new Error("清单不完整");
      return records;
    }
    if (!page.results.length || records.length >= expected)
      throw new Error("清单分页不完整");
  }
}

export function preflight(call = read, checkQueries = false) {
  const project = projectId(call);
  const boards = inventory(call, "dashboards-get-all");
  const rows = inventory(call, "insights-list");
  const registry = { project, dashboardId: null, series: [] };
  const initial = dashboardPlan(registry, {
    project,
    dashboards: boards.map(({ id, name }) => ({ id, name })),
    insights: rows.map(({ id, dashboards }) => ({
      id,
      dashboardIds: dashboards,
    })),
  });
  const names = new Set(
    initial.actions.slice(1).map(({ after }) => after.name),
  );
  const owner = initial.actions[0].after.owner;
  if (
    [...boards, ...rows].some(
      ({ name, description, tags }) =>
        names.has(name) ||
        description?.includes(owner) ||
        tags?.includes(owner),
    )
  )
    throw new Error("发现同名图表或已登记资源，请先核对归属");
  let checked = 0;
  if (checkQueries) {
    for (const item of initial.actions.slice(1)) {
      const result = call(["query", "check", "-"], item.after.source.query);
      if (
        result.isValid !== true ||
        result.internalError ||
        result.errors?.length
      )
        throw new Error("HogQL 校验失败 " + item.key);
      checked++;
    }
  }
  projectId(call);
  // Output only aggregate counts and the public desired definitions.
  return {
    mode: "first-install-preview",
    dashboardCount: boards.length,
    insightCount: rows.length,
    protectedDashboards: dashboard.protectedDashboards.map((id) => ({
      id,
      linkedInsights: rows.filter((row) => row.dashboards.includes(id)).length,
    })),
    queriesChecked: checked,
    plan: initial,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.slice(2).some((arg) => arg !== "--check-queries"))
    throw new Error("仅支持 --check-queries");
  console.log(
    JSON.stringify(
      preflight(read, process.argv.includes("--check-queries")),
      null,
      2,
    ),
  );
}

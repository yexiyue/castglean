import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { board, charts, project, owner } from "./dashboard.mjs";

const path = new URL("./dashboard-registry.json", import.meta.url);
function check(condition, label) {
  if (!condition) throw new Error(label);
}
function hog(...args) {
  return JSON.parse(
    execFileSync("hog", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }),
  );
}
function api(tool, input = {}) {
  const output = hog("api", "call", tool, JSON.stringify(input));
  const reference = output.content?.match(
    /<dashboard-reference [^>]*>([\s\S]+)<\/dashboard-reference>/,
  );
  return reference ? JSON.parse(reference[1]) : output;
}
function list(tool, input) {
  const page = api(tool, input);
  check(!page.next && page.count === page.results.length, "清单不完整");
  return page.results;
}
export function plan(registry, inventory) {
  check(
    inventory.project === project && registry.project === project && registry.owner === owner,
    "项目或归属不匹配",
  );
  const boards = inventory.boards.filter(
    (b) => b.name === board.name || b.tags?.includes(owner),
  );
  const all = inventory.insights.filter(
    (i) => i.tags?.includes(owner) || charts.some((c) => i.name === c.config.name),
  );
  if (!registry.id) {
    check(!boards.length && !all.length && !registry.series.length, "发现同名或遗留资源，停止");
    return ["create", ...charts.map((c) => c.key)];
  }
  check(
    boards.length === 1 &&
      boards[0].id === registry.id &&
      boards[0].name === board.name &&
      boards[0].description === board.description &&
      board.tags.every((t) => boards[0].tags.includes(t)),
    "看板已变化",
  );
  check(
    all.length === registry.series.length &&
      new Set(registry.series.map((s) => s.key)).size === all.length,
    "分析项清单变化",
  );
  const remaining = [];
  for (const { key, config } of charts) {
    const item = registry.series.find((s) => s.key === key);
    if (!item) {
      remaining.push(key);
      continue;
    }
    const live = all.find((i) => i.id === item.id);
    check(
      live &&
        live.short_id === item.short &&
        live.name === config.name &&
        live.description === config.description &&
        config.tags.every((t) => live.tags.includes(t)) &&
        isDeepStrictEqual(live.query, config.query),
      "分析项配置不一致 " + key,
    );
    const links = live.dashboard_tiles.filter((t) => !t.deleted);
    check(
      links.length === 1 && links[0].id === item.tile && links[0].dashboard_id === registry.id,
      "分析项被共享或移位 " + key,
    );
  }
  return remaining;
}
function inventory(registry) {
  const auth = hog("auth", "status");
  check(
    auth.authenticated &&
      auth.projectId === String(project) &&
      auth.host === "https://us.posthog.com",
    "请核对项目",
  );
  const boards = list("dashboards-get-all", {});
  const matches = list("insights-list", { search: "应用更新", limit: 100 });
  const byTag = list("insights-list", { tags: JSON.stringify([owner]), limit: 100 });
  const ids = new Set([...matches, ...byTag].map((i) => i.id));
  const insights = [...ids].map((id) => api("insight-get", { id, include_dashboards: true }));
  if (registry.id) {
    const actual = api("dashboard-get", { id: registry.id });
    check(
      actual.tiles.length === registry.series.length &&
        actual.tiles.every((t) =>
          registry.series.some((s) => s.tile === t.id && s.id === t.insight?.id),
        ),
      "看板布局变化",
    );
  }
  return { project, boards, insights };
}
function save(value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}
function main() {
  const registry = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { project, owner, version: 1, series: [] };
  const actions = plan(registry, inventory(registry));
  console.log({ actions });
  if (process.argv.includes("--create") && actions.length) {
    for (const { config } of charts) {
      const result = hog("query", "run", config.query.source.query);
      check(result.columns?.length && !result.hasMore, "查询预检失败");
    }
    for (const action of actions) {
      check(plan(registry, inventory(registry))[0] === action, "计划过期");
      if (action === "create") {
        const result = api("dashboard-create", board);
        check(Number.isSafeInteger(result.id), "看板标识不可用");
        registry.id = result.id;
      } else {
        const { config } = charts.find((c) => c.key === action);
        const result = api("insight-create", { ...config, dashboards: [registry.id] });
        const live = api("insight-get", { id: result.id, include_dashboards: true });
        const link = live.dashboard_tiles.find(
          (t) => !t.deleted && t.dashboard_id === registry.id,
        );
        check(link && Number.isSafeInteger(result.id), "分析项未关联");
        registry.series.push({
          key: action,
          id: result.id,
          short: live.short_id,
          tile: link.id,
        });
      }
      save(registry);
      console.log("已登记", action, registry.id);
    }
    check(plan(registry, inventory(registry)).length === 0, "回读不一致");
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();

// Local comparison only. Inputs are the saved registry and a fresh inventory export.
// No credentials, PostHog client, or mutation transport.
import { isDeepStrictEqual } from "node:util";
import { dashboard } from "./dashboard.mjs";

const owner = "castglean/build-voice-cloning-studio";
function requireMatch(value, message) {
  if (!value) throw new Error(message);
}
const validId = (id) => Number.isSafeInteger(id) && id > 0;
function unique(records, key) {
  const result = new Map();
  for (const record of records) {
    const id = record[key];
    requireMatch(
      (key === "id" ? validId(id) : id) && !result.has(id),
      "缺少标识、标识类型错误或存在重复记录",
    );
    result.set(id, record);
  }
  return result;
}

export function dashboardPlan(registry, inventory) {
  const { project, protectedDashboards, charts, name, version } = dashboard;
  requireMatch(
    [registry, inventory].every((row) => row.project === project),
    "项目不一致",
  );
  const desired = charts.flatMap(({ key, name, queries, measurement }) =>
    queries.map(({ series, source }) => ({
      key: key + "/" + series,
      config: {
        name,
        description: `按安装去重，起点为${measurement.denominator}。观察 ${measurement.cohortHours} 小时，未满窗口的安装单列。`,
        source,
        version,
      },
    })),
  );
  const definitions = unique(desired, "key");
  const boards = unique(inventory.dashboards, "id");
  const insights = unique(inventory.insights, "id");
  requireMatch(
    protectedDashboards.every((id) => boards.has(id)),
    "清单缺少需保护的既有看板",
  );
  requireMatch(
    [...boards.values(), ...insights.values()].every(
      (row) => row.project == null || row.project === project,
    ),
    "清单含其他项目的记录",
  );
  const owned = inventory.dashboards.filter(
    (board) => board.owner === owner || board.name === name,
  );
  const actions = [];
  const board = boards.get(registry.dashboardId);
  if (registry.dashboardId == null) {
    requireMatch(
      owned.length === 0 && registry.series.length === 0,
      "看板已存在或登记不完整，需先核对",
    );
    actions.push({
      action: "create_dashboard",
      after: { owner, name, version },
    });
  } else {
    requireMatch(
      !protectedDashboards.includes(Number(registry.dashboardId)) &&
        board?.owner === owner &&
        owned.length === 1 &&
        board.name === name,
      "看板受保护、重复或归属不符",
    );
    requireMatch(
      validId(board.version) && board.version <= version &&
        board.version === registry.version,
      "看板版本不兼容",
    );
    if (board.version < version)
      actions.push({
        action: "update_version",
        id: board.id,
        before: board.version,
        after: version,
      });
  }
  const registered = unique(registry.series, "key");
  unique(registry.series, "id");
  for (const row of registry.series) {
    const actual = insights.get(row.id);
    requireMatch(
      definitions.has(row.key) &&
        actual?.key === row.key &&
        actual.owner === owner,
      "未知图表或归属不符",
    );
    requireMatch(
      board && isDeepStrictEqual(actual.dashboardIds, [board.id]),
      "图表被共享或不在专用看板",
    );
  }
  for (const insight of inventory.insights) {
    requireMatch(
      Array.isArray(insight.dashboardIds) && insight.dashboardIds.every(validId),
      "图表关联看板标识不完整",
    );
    if (
      insight.owner === owner ||
      (board && insight.dashboardIds.includes(board.id))
    )
      requireMatch(
        registered.get(insight.key)?.id === insight.id,
        "发现未登记的图表，需先核对",
      );
  }
  for (const { key, config } of desired) {
    const row = registered.get(key);
    if (!row)
      actions.push({ action: "create_series", key, owner, after: config });
    else {
      const { config: before } = insights.get(row.id);
      requireMatch(
        before && validId(before.version) && before.version <= version,
        "图表版本不兼容",
      );
      if (!isDeepStrictEqual(before, config))
        actions.push({
          action: "update_series",
          id: row.id,
          key,
          before,
          after: config,
        });
    }
  }
  // The diff must survive a later edit of the in-memory inventory.
  return structuredClone({ project, version, dashboardId: registry.dashboardId, actions });
}

// Compare three local snapshots. A failed/partial deployment needs a fresh
// inventory, never a guessed inverse. New definitions are only detached;
// this draft has no delete action or transport.
export function dashboardRollbackPlan(before, deployed, current) {
  const forward = dashboardPlan(before.registry, before.inventory);
  const { dashboardId } = deployed.registry;
  const snapshot = ({ registry, inventory }) => {
    requireMatch(
      registry.dashboardId === dashboardId &&
        dashboardPlan(registry, inventory).actions.length === 0,
      "部署回读不完整或配置已变更",
    );
    return {
      board: inventory.dashboards.find((item) => item.id === dashboardId),
      series: new Map(inventory.insights
        .filter((item) => item.owner === owner)
        .map((item) => [item.key, item])),
    };
  };
  const applied = snapshot(deployed);
  requireMatch(isDeepStrictEqual(applied, snapshot(current)), "部署后归属、定义或布局已变化");
  const original = before.inventory.dashboards.find((item) => item.id === dashboardId);
  requireMatch(
    forward.dashboardId == null ? !original : forward.dashboardId === dashboardId,
    "部署前后看板标识冲突",
  );
  for (const row of before.registry.series)
    requireMatch(applied.series.get(row.key)?.id === row.id, "部署前后图表标识冲突");
  const actions = [];
  for (const step of forward.actions.toReversed()) {
    if (step.action === "create_series") {
      const { id } = applied.series.get(step.key);
      requireMatch(!before.inventory.insights.some((row) => row.id === id), "新图表复用了既有标识");
      actions.push({ action: "detach_series", key: step.key, id, dashboardId });
    } else if (step.action === "update_series" || step.action === "update_version") {
      actions.push({ ...step, before: step.after, after: step.before });
    }
  }
  if (original && !isDeepStrictEqual(original.layout, applied.board.layout)) {
    requireMatch(
      original.layout != null && applied.board.layout != null &&
        forward.actions.some((step) => step.action === "create_series"),
      "布局快照缺失或布局变动不属于本次新增",
    );
    actions.push({
      action: "restore_layout", id: dashboardId,
      before: applied.board.layout, after: original.layout,
    });
  }
  return structuredClone({ project: forward.project, dashboardId, actions });
}

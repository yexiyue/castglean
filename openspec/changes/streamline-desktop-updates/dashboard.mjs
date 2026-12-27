// Pure definitions. No credentials or production event writes.
export const project = 844644;
export const owner = "castglean/streamline-desktop-updates";
export const board = {
  name: "拾角 · 应用更新",
  tags: [owner, "schema:1"],
  description:
    "近 30 天 · 稳定渠道 · 匿名安装。仅覆盖同意使用分析并上报的设备，内部流量按已知标记排除，未标记的内部安装可能计入。七日窗口未满单列，未观测到成功不等于失败。",
};
const common = `timestamp < now() AND distinct_id != '' AND properties.analytics_schema = 2
  AND properties.source = 'rust_host' AND properties.channel = 'stable'
  AND coalesce(toString(properties.is_test_user), 'false') NOT IN ('true','1')
  AND coalesce(toString(properties.is_internal), 'false') NOT IN ('true','1')`;
const recent = "now() - INTERVAL 30 DAY";
const identity = "inst, src, dst";
const dimensions = "platform, src, dst";
export const events = `SELECT distinct_id AS inst, timestamp AS ts, event AS ev,
  properties.os AS platform, properties.from_version AS src, properties.to_version AS dst,
  properties.origin AS origin, properties.reason AS why
  FROM events WHERE ${common} AND properties.update_schema = 1 AND event LIKE 'desktop_update_%'`;
const discovery = `WITH logs AS (${events}),
  found AS (SELECT *, minIf(toNullable(ts), ev='desktop_update_available') OVER (PARTITION BY ${identity}) AS t0 FROM logs),
  journeys AS (SELECT * FROM found WHERE t0 >= ${recent} AND ts>=t0 AND ts<t0+INTERVAL 168 HOUR)`;
const mature = "t0+INTERVAL 168 HOUR<=now()";
const completed = "minIf(toNullable(ts), ev='desktop_update_succeeded')";
const pct = (a, b) => `round(100.0 * ${a} / nullIf(${b},0),1)`;

const coverage = `WITH launches AS (SELECT distinct_id AS inst, timestamp AS ts,
 toDate(timestamp,'Asia/Shanghai') AS day, coalesce(properties.app_version,'unknown') AS ver,
 max(timestamp) OVER (PARTITION BY inst,day) AS last_ts
 FROM events WHERE ${common} AND event='app_launched' AND timestamp>=${recent}),
 latest AS (SELECT day,inst,if(uniqExact(ver)=1,any(ver),'unknown') AS version FROM launches WHERE ts=last_ts GROUP BY day,inst)
 SELECT day AS 日期,version AS 版本,count() AS 安装数, ${pct("count()", "sum(count()) OVER (PARTITION BY day)")} AS 占比百分数
 FROM latest GROUP BY day,version ORDER BY day DESC, 安装数 DESC`;

const steps = [
  "viewed",
  "download_started",
  "download_completed",
  "install_started",
  "succeeded",
];
const ordered = steps.map(
  (event, i) =>
    `s${i + 1} AS (SELECT *, minIf(toNullable(ts),ev='desktop_update_${event}' AND ts>=t${i}) OVER (PARTITION BY ${identity}) AS t${i + 1} FROM ${i ? "s" + i : "journeys"})`,
);
const count = (i) => `countIf(${mature} AND isNotNull(t${i}))`;
const funnel = `${discovery},${ordered.join(",\n")},
 paths AS (SELECT ${identity},platform,t0,t1,t2,t3,t4,t5, ${completed} AS success_at, countIf(ev='desktop_update_deferred') AS delayed
 FROM s5 GROUP BY ${identity},platform,t0,t1,t2,t3,t4,t5)
 SELECT platform AS 系统,src AS 原版,dst AS 目标,countIf(${mature}) AS 成熟发现,
 ${["查看", "下载", "已下载", "安装", "成功"].map((label, i) => `${count(i + 1)} AS ${label}, ${pct(count(i + 1), count(i))} AS ${label}转化百分数`).join(",\n")},
 ${pct(count(5), count(0))} AS 总转化百分数, countIf(NOT (${mature})) AS 未满七天,
 countIf(${mature} AND delayed>0) AS 推迟, countIf(${mature} AND isNull(t5) AND isNotNull(success_at)) AS 缺步成功
 FROM paths GROUP BY ${dimensions} ORDER BY 成熟发现 DESC`;

function stage(name, origin, label) {
  const start = `ev='desktop_update_${name}_started'`;
  const fail = `ev='desktop_update_failed' AND origin='${origin}'`;
  const within = `ts>=t0 AND ts<t0+INTERVAL 168 HOUR`;
  const bad = `${mature} AND failed>0`;
  return `SELECT platform AS 系统,src AS 原版,dst AS 目标,'${label}' AS 阶段,
 countIf(${mature}) AS 成熟路径,countIf(${bad}) AS 失败路径,
 ${pct("countIf(" + bad + ")", "countIf(" + mature + ")")} AS 失败百分数,
 countIf(t0+INTERVAL 168 HOUR>now()) AS 未满七天,
 sum(orphan) AS 无起点异常次数, arrayDistinct(arrayFlatten(groupArrayIf(reasons,${bad}))) AS 失败原因
 FROM (SELECT ${identity}, platform,t0, countIf(${fail} AND ${within}) AS failed,
 countIf(${fail} AND (isNull(t0) OR ts<t0)) AS orphan, groupUniqArrayIf(why,${fail} AND ${within}) AS reasons
 FROM (SELECT *,minIf(toNullable(ts),${start}) OVER (PARTITION BY ${identity}) AS t0
 FROM logs WHERE ts>=${recent} AND (${start} OR (${fail})))
 GROUP BY ${identity}, platform,t0)
 GROUP BY ${dimensions}`;
}
const failures = `WITH logs AS (${events})
 ${stage("download", "transfer", "下载")} UNION ALL ${stage("install", "install", "安装")}
 UNION ALL SELECT platform,src,dst,if(origin='check','检查','缓存复验'),0,0,NULL,0,count(),groupUniqArray(why)
 FROM logs WHERE ts>=${recent} AND ev='desktop_update_failed' AND origin IN ('cache','check') GROUP BY ${dimensions},origin`;
const duration = `${discovery},paths AS (SELECT ${identity}, platform,t0,
 minIf(toNullable(ts), ev='desktop_update_succeeded' AND ts>=t0 AND ts<t0+INTERVAL 168 HOUR) AS success_at,
 countIf(ev='desktop_update_succeeded' AND ts<t0) AS skew
 FROM found WHERE t0>=${recent} GROUP BY ${identity},platform,t0),
 durations AS (SELECT *,dateDiff('second',t0,success_at) AS seconds FROM paths)
 SELECT platform AS 系统,src AS 原版,dst AS 目标,countIf(${mature} AND seconds>=0) AS 有效路径,
 if(countIf(${mature} AND seconds>=0)>0,round(quantileIf(0.5)(seconds,${mature} AND seconds>=0)/60,1),NULL) AS 中位分钟,
 if(countIf(${mature} AND seconds>=0)>0,round(quantileIf(0.9)(seconds,${mature} AND seconds>=0)/60,1),NULL) AS P90分钟,
 countIf(${mature} AND isNull(success_at)) AS 未观测到成功,countIf(skew>0) AS 时间异常,countIf(NOT (${mature})) AS 未满七天
 FROM durations GROUP BY ${dimensions}`;

export const charts = [
  [
    "U1",
    "启动版本分布",
    "按上海日期取每台匿名安装最后一次宿主启动，显示版本覆盖百分数。",
    coverage,
  ],
  [
    "U2",
    "七日更新漏斗",
    "按安装与源、目标版本去重。相邻步骤按顺序统计，百分数以 100 为满值。",
    funnel,
  ],
  [
    "U3",
    "各阶段失败率",
    "同一路径重试不重复计数。检查和缓存异常只看次数，失败后重试成功仍计入失败路径。",
    failures,
  ],
  [
    "U4",
    "启用新版需要多久",
    "七日内实际启动目标版本，按分钟统计，含中间事件缺失的成功。",
    duration,
  ],
].map(([key, title, description, query]) => ({
  key,
  config: {
    name: `应用更新 · ${title}`,
    description,
    tags: [...board.tags, key.toLowerCase()],
    query: {
      kind: "DataVisualizationNode",
      display: "ActionsTable",
      source: {
        kind: "HogQLQuery",
        query: query.replace(/(AS |ORDER BY |, )((?:P90)?[一-龥0-9]*[一-龥]+)/gu, "$1`$2`"),
      },
    },
  },
}));

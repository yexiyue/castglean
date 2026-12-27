// Read-only definitions. No PostHog client or event submission.
import { pathToFileURL } from "node:url";

const schema = "properties.clone_schema = 1";
const host = "properties.source = 'rust_host'";
const isClone = "event = 'voice_created' AND properties.kind = 'clone'";
const first = `${host} AND ${isClone} AND properties.backend = 'imported' AND properties.first_in_cohort = true`;
const setup =
  "event = 'setup_voice_options_viewed' AND properties.first_run = true";
const completed = "event = 'setup_completed' AND properties.first_run = true";
const source = (kind) =>
  "event = 'voice_clone_source_selected' AND properties.source_kind = '" +
  kind +
  "'";
const ready = (kind) =>
  "event = 'voice_reference_ready' AND properties.source_kind = '" + kind + "'";
const recent = "timestamp >= now() - INTERVAL 30 DAY AND timestamp < now()";
const where = recent + " AND properties.analytics_schema = 2";
const installed = "isNotNull(distinct_id) AND distinct_id != ''";
const inReport = "t0 >= now() - INTERVAL 30 DAY";
const day = (time) => "toDate(" + time + ", 'Asia/Shanghai')";
const matureAfter = (hours) => "t0 + INTERVAL " + hours + " HOUR <= now()";
const count = (condition) => "countIf(" + condition + ")";
const rate = (numerator, denominator) =>
  "1.0 * " + numerator + " / nullIf(" + denominator + ", 0)";

// Select t0 before the report filter. A later first marker must not move an
// installation into a newer cohort. Keep a nullable t0 for orphan diagnostics.
const firstCreations = `SELECT install, t0,
  count() AS markers, uniqExact(created_at) AS marker_times,
  CASE WHEN countIf(created_at = t0 AND reopened = true) > 0 THEN 1
       WHEN countIf(created_at = t0 AND reopened = false) > 0 THEN 0 END AS cohort_reopened,
  minIf(toNullable(created_at), created_at > t0 AND reopened = true) AS next_start
  FROM (SELECT distinct_id AS install, timestamp AS created_at,
    properties.cohort_reopened AS reopened,
    toNullable(min(timestamp) OVER (PARTITION BY distinct_id)) AS t0
    FROM events WHERE timestamp < now() AND properties.analytics_schema = 2
      AND ${installed} AND ${schema} AND ${first}) AS creation_markers
  GROUP BY install, t0`;
const sameCohort = "(isNull(next_start) OR timestamp < next_start)";
const rollup = (dims, metrics, condition) =>
  `SELECT ${dims}, ${metrics} FROM events
   WHERE ${where} AND ${schema} AND (${condition}) GROUP BY ${dims}`;

// Anchor on the first eligible event per installation. Steps are ordered, outcomes are independent.
function cohort(
  start,
  hours,
  fields,
  {
    ordered = false,
    plainStart = false,
    timings = false,
    includeRates = false,
    unselected = false,
    returns = {},
  } = {},
) {
  const creation = start === first;
  const base = creation
    ? firstCreations
    : `SELECT distinct_id AS install, min(timestamp) AS t0 FROM events
       WHERE ${where} AND ${installed} AND ${plainStart ? "1 = 1" : schema}
       AND ${start} GROUP BY distinct_id`;
  const ctes = ["cohort AS (" + base + ")"];
  let input = "cohort";
  const labels = [];
  // Independent outcomes share one scan. Only ordered steps and calendar-day
  // comparisons need the timestamp of an earlier step.
  const stages = ordered
    ? Object.entries(fields).map(([key, value]) => ({ [key]: value }))
    : [fields];
  if (Object.keys(returns).length) stages.push(returns);
  for (const group of stages) {
    const previous = ordered && labels.length ? labels.at(-1) : "t0";
    const columns = [
      "install",
      "t0",
      ...(creation ? ["cohort_reopened", "next_start"] : []),
      ...labels,
    ].join(", ");
    const next = "stage" + ctes.length;
    const outcomes = Object.entries(group).map(([label, definition]) => {
      const [condition, limit = hours] = Array.isArray(definition)
        ? definition
        : [definition];
      labels.push(label);
      return `minIf(toNullable(timestamp), isNotNull(${previous}) AND timestamp >= ${previous}
        AND timestamp < t0 + INTERVAL ${limit} HOUR
        ${creation ? "AND " + host + " AND " + sameCohort : ""} AND (${condition})) AS ${label}`;
    });
    ctes.push(`${next} AS (SELECT ${columns}, ${outcomes.join(", ")}
      FROM ${input} INNER JOIN events ON events.distinct_id = ${input}.install
      WHERE ${where} AND ${inReport} GROUP BY ${columns})`);
    input = next;
  }
  const mature = matureAfter(hours);
  const metrics = labels.flatMap((key) => {
    const n = count(mature + " AND isNotNull(" + key + ")");
    const columns = [n + " AS " + key + "_installs"];
    if (creation || includeRates) columns.push(rate(n, count(mature)) + " AS " + key + "_rate");
    return columns;
  });
  if (unselected)
    metrics.push(
      "countIf(" + mature + " AND isNull(chosen)) AS unselected_installs",
    );
  if (timings) {
    for (const key of Object.keys(fields)) {
      const valid = mature + " AND isNotNull(" + key + ")";
      metrics.push(
        "CASE WHEN countIf(" +
          valid +
          ") >= 20 THEN quantileIf(0.5)(dateDiff('second', t0, " +
          key +
          "), " +
          valid +
          ") END AS " +
          key +
          "_p50_seconds",
      );
    }
  }
  const split = creation ? ", cohort_reopened" : "";
  return `WITH ${ctes.join(",\n")}
    SELECT ${day("t0")} AS start_day${split}, countIf(${mature}) AS mature,
      countIf(NOT (${mature})) AS pending, ${metrics.join(", ")}
    FROM ${input} GROUP BY start_day${split} ORDER BY start_day${split}`;
}
const event = (name) => schema + " AND event = '" + name + "'";
const scoped = (name, scope) =>
  event(name) + " AND properties.scope = '" + scope + "'";
const firstStarted = scoped("voice_clone_listening_started", "first");
const reused = (scope, kind) =>
  scoped("voice_clone_reused", scope) + " AND properties.reuse = '" + kind + "'";
const returned = (scope, playback) =>
  reused(scope, "return_day") +
  ` AND isNotNull(${playback}) AND ${day("timestamp")} > ${day(playback)}`;
function sevenDayValue() {
  const fields = {};
  const returns = {};
  for (const scope of ["first", "any"]) {
    const play = scope + "_play";
    fields[play] = scoped("voice_clone_listening_started", scope);
    fields[scope + "_five"] = scoped("voice_clone_listening_milestone", scope);
    fields[scope + "_cross_chapter"] = reused(scope, "chapter");
    fields[scope + "_cross_book"] = reused(scope, "book");
    returns[scope + "_returned"] = returned(scope, play);
  }
  return cohort(first, 168, fields, { returns });
}
const ordered = { ordered: true };
const stage = (name) => event("voice_clone_preview_" + name);
const selected = (name) =>
  event("voice_creation_method_selected") +
  " AND properties.method = 'clone' AND properties.entry = '" +
  name +
  "'";
const page = (route) =>
  "event = '$pageview' AND properties.route_template = '" + route + "'";
const branches = [
  "import_first_book",
  "enter_library",
  "finish",
  "create_voice",
  "official_voices",
];
const ended = "event = 'voice_clone_attempt_ended'";
const playedDraft = ended + " AND properties.preview_played = true";
const previewResult =
  "event IN ('voice_clone_preview_completed','voice_clone_preview_failed')";
const success = "event = 'voice_clone_preview_completed' AND properties.outcome = 'success'";
const failure = "event = 'voice_clone_preview_failed' AND properties.outcome = 'failed'";
const cancelled = "event = 'voice_clone_preview_failed' AND properties.outcome = 'cancelled'";
const eligible = `((${success}) OR (${failure}))`;
const terminal = `(${eligible} OR (${cancelled}))`;
const latency = "properties.elapsed_ms BETWEEN 0 AND 3600000";
const pair = `properties.preferred_model = properties.model
  AND properties.rating = 'up' AND properties.compared_model != properties.preferred_model`;
const single = "isNull(properties.preferred_model) AND isNull(properties.compared_model)";

// Keep the actual denominator. An absent answer is neither a refusal nor a
// negative reading. Suppress the rate if an eligible draft lacks its answer.
function draftRate(label, field, base = "1 = 1", test = "= true") {
  const yes = count(`${base} AND properties.${field} ${test}`);
  const missing = count(`${base} AND isNull(properties.${field})`);
  return `${yes} AS ${label}, ${missing} AS ${label}_missing,
    CASE WHEN ${missing} = 0 THEN ${rate(yes, count(base))} END AS ${label}_rate`;
}
function qualityCheck(flag) {
  const field = "properties." + flag;
  const checked = count("isNotNull(" + field + ")");
  const problem = count(field + " = true");
  const name = flag === "noisy" ? "noise" : flag;
  return `${checked} AS ${name}_checked, count() - ${checked} AS ${name}_missing,
    ${problem} AS ${flag}, ${rate(problem, checked)} AS ${flag}_rate`;
}
const offered = "properties.recommended_offered = true";
const recognized = "properties.asr_used = true";
const draftStats = `count() AS attempts,
  countIf(properties.outcome = 'cancelled') AS cancelled,
  ${draftRate("heard", "preview_played")},
  ${draftRate("saved", "outcome", "1 = 1", "= 'success'")}`;

const supported = "properties.analytics_schema = 2 AND " + schema;
const validCoverage = "properties.coverage IN ('matched','other','unknown')";
const unknownCoverage = "properties.coverage = 'unknown'";
const matureWeek = matureAfter(168);
const reuseKind = "CASE WHEN event = 'voice_clone_reused' THEN properties.reuse END";
const validSignal = `properties.scope IN ('first','any') AND
  (event != 'voice_clone_reused' OR properties.reuse IN ('chapter','book','return_day'))`;

// A request and a terminal event have no common attempt ID. Keep shortfalls
// and surpluses separate *before* aggregating installations. Either can also
// be caused by the edges of the report window or disabled telemetry.
const previewBalance = `SELECT model_code, device_code, count() AS installs,
  sum(requests) AS requested, sum(terminals) AS ended, sum(invalid) AS invalid_results,
  sum(CASE WHEN requests > terminals THEN requests - terminals ELSE 0 END) AS terminal_deficit,
  sum(CASE WHEN terminals > requests THEN terminals - requests ELSE 0 END) AS terminal_surplus,
  countIf(requests = 0 AND terminals > 0) AS no_request_installs,
  countIf(requests > 0 AND terminals = 0) AS no_terminal_installs
  FROM (SELECT distinct_id, properties.model AS model_code, properties.device AS device_code,
    countIf(event = 'voice_clone_preview_requested') AS requests,
    ${count(terminal)} AS terminals,
    countIf(${previewResult}) - ${count(terminal)} AS invalid
    FROM events WHERE ${where} AND ${schema} AND ${installed}
    AND (event = 'voice_clone_preview_requested' OR ${previewResult})
    GROUP BY distinct_id, properties.model, properties.device) AS balance
  GROUP BY model_code, device_code`;

// Each scoped milestone counts at most once per installation.
// Extra observations flag possible duplicates, not proof of transport replay.
const signals = `WITH origins AS (${firstCreations}),
  observations AS (SELECT distinct_id, event AS signal, properties.scope AS voice_scope,
    ${reuseKind} AS reuse_kind, count() AS receipts,
    countIf(isNull(t0) OR timestamp < t0) AS no_start,
    countIf(isNotNull(t0) AND timestamp >= t0 + INTERVAL 168 HOUR) AS outside_window,
    countIf(${validSignal}) AS classified,
    countIf(isNotNull(next_start) AND timestamp >= next_start
      AND timestamp < t0 + INTERVAL 168 HOUR) AS after_reopen,
    countIf(${validSignal} AND isNotNull(t0) AND ${sameCohort}
      AND timestamp >= t0 AND timestamp < t0 + INTERVAL 168 HOUR) AS in_window
    FROM events LEFT JOIN origins ON events.distinct_id = origins.install
    WHERE ${where} AND ${schema} AND ${installed} AND ${host}
      AND event IN ('voice_clone_listening_started','voice_clone_listening_milestone','voice_clone_reused')
    GROUP BY distinct_id, event, properties.scope, ${reuseKind})
  SELECT signal, voice_scope, reuse_kind, count() AS installs, sum(receipts) AS total,
    sum(no_start) AS missing_start, sum(outside_window) AS expired,
    sum(after_reopen) AS subsequent_cohort,
    sum(receipts - classified) AS invalid_scope_or_reuse,
    countIf(in_window > 0) AS in_window_installs,
    sum(in_window) - countIf(in_window > 0) AS repeated_in_window
    FROM observations GROUP BY signal, voice_scope, reuse_kind`;

const measurement = {
  L1: ["安装", "首次进入创建页（设计或克隆）", 24],
  L2: ["安装", "首次进入音色克隆，含直达", 24],
  L3: ["安装", "首次实际播放克隆试听", 24],
  L4: ["安装", "首次保存克隆音色", 168],
  A1: ["安装", "首启选项曝光", 24],
  A2: ["安装", "首启选项曝光，耗时另从首次启动计算", 168],
  F1: ["安装", "音色中心访问，直达按入口另计", 24],
  F2: ["安装", "选择麦克风", 24],
  F3: ["安装、文件、参考", "选择文件，文件结果与确认素材另计", 24],
  F4: ["安装", "确认参考", 24],
  F5: ["安装", "首次创建后成熟的安装，依次到达，复听须晚于开播自然日", 168],
  K1: ["安装", "首次创建后成熟的安装，first 与 any 分列，复听按各自开播自然日", 168],
  Q1: ["素材与草稿", "各项可用检测、已提供的推荐或已使用的转写"],
  Q2: ["操作与草稿", "处理终态或已结束草稿"],
  M1: ["模型尝试", "终态中排除取消，耗时按有效样本"],
  M2: ["反馈与草稿", "已播放且已结束的草稿"],
  D1: ["事件与安装", "协议覆盖、有效归因检查及首次创建安装，成熟度按创建日", 168],
};
function chart(key, name, queries, missing = []) {
  const [unit, denominator, hours] = measurement[key];
  const rows = Object.entries(queries).map(([series, query]) => ({
    series,
    source: { kind: "HogQLQuery", query },
    properties: [
      ...new Set(Array.from(query.matchAll(/properties\.(\w+)/g), (m) => m[1])),
    ].sort(),
    events: [
      ...new Set(
        Array.from(
          query.matchAll(/'((?:voice_|setup_|listening_|project_)\w+|\$pageview)'/g),
          (m) => m[1],
        ),
      ),
    ].sort(),
  }));
  return {
    key,
    name,
    missing,
    measurement: {
      unit,
      denominator,
      cohortHours: hours ?? null,
      lookbackDays: 30,
      timezone: "Asia/Shanghai",
      versionFilter: key === "D1"
        ? "versions 保留旧协议作对照，其他系列 analytics_schema=2、clone_schema=1"
        : "analytics_schema=2，克隆事件 clone_schema=1",
    },
    queries: rows,
  };
}
export const diagnostics = {
  project: 844644,
  version: 3,
  draft: true,
  missing: ["发布版本与内部流量过滤", "平台、渠道和创建回执字段的线上覆盖率"],
  name: "音色克隆与声音创作",
  protectedDashboards: [2558194, 2562172],
  charts: [
    chart(
      "A1",
      "首启选择",
      {
        choices: cohort(
          setup,
          24,
          {
            chosen:
              event("setup_voice_action_selected") +
              " AND properties.first_run = true",
          },
          { unselected: true },
        ),
        ...Object.fromEntries(
          branches.map((action) => [
            action,
            cohort(
              setup,
              24,
              {
                selected:
                  event("setup_voice_action_selected") +
                  " AND properties.first_run = true AND properties.action = '" +
                  action +
                  "'",
                finished:
                  schema +
                  " AND " +
                  completed +
                  " AND properties.action = '" +
                  action +
                  "'",
                arrived:
                  event("setup_voice_destination_viewed") +
                  " AND properties.first_run = true AND properties.action = '" +
                  action +
                  "'",
              },
              ordered,
            ),
          ]),
        ),
      },
      [],
    ),
    chart(
      "A2",
      "首次听书保护",
      {
        timing: cohort(
          "event = 'setup_started' AND properties.first_run = true",
          168,
          {
            finished: [schema + " AND " + completed, 24],
            skipped: [
              event("setup_skipped") + " AND properties.first_run = true",
              24,
            ],
            started: "event = 'listening_started'",
          },
          { timings: true },
        ),
        listening: cohort(setup, 168, {
          imported: ["event = 'project_imported'", 24],
          started: "event = 'listening_started'",
          five_minutes:
            "event = 'listening_milestone' AND properties.minutes = 5",
        }),
      },
      [],
    ),
    chart("F1", "发现克隆", {
      library: cohort(
        page("/voices"),
        24,
        { opened: page("/voices/new"), activated: selected("library") },
        { ordered: true, plainStart: true },
      ),
      direct: rollup(
        "properties.entry",
        "uniqExact(distinct_id) AS installs",
        "event = 'voice_creation_method_selected' AND properties.method = 'clone'",
      ),
    }),
    chart("F2", "麦克风录音", {
      mic: cohort(
        source("mic"),
        24,
        {
          granted:
            event("voice_recording_permission_result") +
            " AND properties.status = 'granted'",
          started: event("voice_recording_started"),
          recorded:
            event("voice_recording_completed") +
            " AND properties.outcome = 'success'",
          confirmed: schema + " AND " + ready("mic"),
        },
        ordered,
      ),
    }),
    chart("F3", "文件导入", {
      file: cohort(
        source("file"),
        24,
        {
          imported:
            event("voice_reference_import_result") +
            " AND properties.outcome = 'success'",
          confirmed: schema + " AND " + ready("file"),
        },
        ordered,
      ),
      selection: rollup(
        "properties.edited, properties.recommended_offered, properties.recommended_accepted",
        "count() AS ready_count",
        ready("file"),
      ),
      formats: rollup(
        "properties.format, properties.outcome",
        "count() AS files",
        "event = 'voice_reference_import_result'",
      ),
    }),
    chart(
      "F4",
      "试听与直接保存",
      {
        preview: cohort(
          "event = 'voice_reference_ready'",
          24,
          {
            requested: stage("requested"),
            generated: stage("completed"),
            played: stage("played"),
            saved:
              schema +
              " AND " +
              isClone +
              " AND properties.save_path = 'previewed'",
          },
          ordered,
        ),
        direct: cohort("event = 'voice_reference_ready'", 24, {
          saved:
            schema + " AND " + isClone + " AND properties.save_path = 'direct'",
        }),
      },
      [],
    ),
    chart(
      "F5",
      "实际使用",
      {
        steps: cohort(
          first,
          168,
          {
            applied:
              event("voice_clone_applied") +
              " AND properties.first_in_cohort = true",
            generated:
              event("voice_clone_synthesis_completed") +
              " AND properties.first_in_cohort = true",
            played: firstStarted,
            returned: returned("first", "played"),
          },
          ordered,
        ),
      },
      ["发行包首次建组、绑定、生成和播放回执的端到端验证"],
    ),
    chart("K1", "七日价值", { cohorts: sevenDayValue() }, ["发行包实际收听跨度与线上里程碑对账"]),
    chart(
      "Q1",
      "素材质量",
      {
        recommendations: rollup(
          "properties.source_kind",
          `count() AS drafts, ${count(offered)} AS offered,
           countIf(isNull(properties.recommended_offered)) AS offered_missing,
           ${draftRate("accepted", "recommended_accepted", offered)},
           ${count(recognized)} AS recognized,
           countIf(isNull(properties.asr_used)) AS recognized_missing,
           ${draftRate("corrected", "asr_edited", recognized)}`,
          ended,
        ),
        checks: rollup(
          "properties.source_kind, properties.duration_bucket",
          "count() AS checks, " +
            ["quiet", "clipped", "silent", "noisy"].map(qualityCheck).join(", "),
          "event = 'voice_reference_quality_checked'",
        ),
        rerecords: rollup(
          "properties.rerecord_bucket",
          "count() AS drafts, countIf(properties.outcome = 'success') AS saved",
          ended + " AND properties.source_kind = 'mic'",
        ),
        restarts: rollup(
          day("timestamp"),
          "count() AS restarts, uniqExact(distinct_id) AS installs",
          "event = 'voice_recording_restarted'",
        ),
      },
      ["音乐、多人检测及可用性"],
    ),
    chart(
      "Q2",
      "处理效果",
      {
        retries: rollup(
          "properties.source_kind, properties.retry_bucket",
          draftStats,
          ended,
        ),
        operations: rollup(
          "properties.operation, properties.action, properties.outcome",
          "count() AS actions",
          "event = 'voice_reference_processing_result'",
        ),
        attempts: rollup(
          "properties.processed, properties.reverted",
          draftStats,
          ended,
        ),
      },
      [],
    ),
    chart(
      "M1",
      "试听性能",
      {
        requests: rollup(
          "properties.model, properties.device, properties.source_kind, properties.text_kind, properties.retry",
          "count() AS attempts",
          "event = 'voice_clone_preview_requested'",
        ),
        results: rollup(
          "properties.model, properties.device",
          `count() AS results, ${count(success)} AS successes,
           ${count(failure)} AS failures, ${count(cancelled)} AS cancelled,
           count() - ${count(terminal)} AS invalid, ${count(eligible)} AS eligible,
           ${rate(count(success), count(eligible))} AS success_rate`,
          previewResult,
        ),
        reasons: rollup(
          "properties.model, properties.device, properties.outcome, properties.reason",
          "count() AS attempts",
          `(${failure}) OR (${cancelled})`,
        ),
        timing: rollup(
          "properties.model, properties.device, event, properties.outcome, properties.reason",
          `count() AS samples, ${count(latency)} AS attempts,
           countIf(isNull(properties.elapsed_ms)) AS missing_ms,
           countIf(isNotNull(properties.elapsed_ms) AND NOT (${latency})) AS invalid_ms,
           CASE WHEN ${count(latency)} >= 20 THEN quantileIf(0.5)(properties.elapsed_ms, ${latency}) END AS p50,
           CASE WHEN ${count(latency)} >= 20 THEN quantileIf(0.95)(properties.elapsed_ms, ${latency}) END AS p95`,
          `${terminal} OR event = 'voice_clone_preview_played'`,
        ),
      },
      ["设备来自请求，首播为每个结果首次播放距草稿首请求的耗时", "失败原因当前仅 other，取消为 interrupted"],
    ),
    chart(
      "M2",
      "听感反馈",
      {
        changes: rollup(
          "properties.model_changed, properties.retry_bucket, properties.preview_played",
          "count() AS drafts, countIf(properties.preview_played = true) AS played",
          ended,
        ),
        preferences: rollup(
          "properties.preferred_model, properties.compared_model",
          "count() AS selections",
          `event = 'voice_clone_feedback_submitted' AND ${pair}`,
        ),
        feedback: rollup(
          "properties.model, properties.rating, properties.reason",
          "count() AS ratings",
          `event = 'voice_clone_feedback_submitted' AND ${single}
           AND isNotNull(properties.model) AND properties.rating IN ('up','down')`,
        ),
        attempts: rollup(
          "properties.source_kind",
          `count() AS played, countIf(properties.outcome = 'cancelled') AS cancelled,
           ${draftRate("feedback", "feedback_given")},
           ${draftRate("accepted", "first_attempt_accepted")},
           ${draftRate("changed", "model_changed")},
           ${draftRate("retried", "retry_bucket", "1 = 1", "IN ('1','2','3_plus')")}`,
          playedDraft,
        ),
      },
      ["真实样本覆盖"],
    ),
    chart(
      "D1",
      "观测覆盖",
      {
        paired: `SELECT count() AS installs,
          countIf(frontend > 0 AND host > 0) AS both_sources,
          countIf(frontend > 0 AND host = 0) AS frontend_only,
          countIf(frontend = 0 AND host > 0) AS host_only,
          countIf(frontend = 0 AND host = 0) AS unknown_source
          FROM (SELECT distinct_id, countIf(properties.source = 'web_frontend') AS frontend,
            countIf(properties.source = 'rust_host') AS host FROM events
            WHERE ${where} AND ${schema} AND ${installed}
            GROUP BY distinct_id) AS coverage_by_install HAVING count() > 0`,
        versions: `SELECT properties.app_version, properties.source, properties.os, properties.channel,
          count() AS total, ${count(supported)} AS covered,
          ${rate(count(supported), "count()")} AS covered_rate,
          countIf(isNull(properties.clone_schema)) AS missing_schema,
          uniqExact(distinct_id) AS installs
          FROM events WHERE ${recent} AND (event = 'setup_completed' OR (${isClone})
            OR (event = 'voice_creation_method_selected' AND properties.method = 'clone'))
          GROUP BY properties.app_version, properties.source, properties.os, properties.channel`,
        creation: `SELECT count() AS creations,
          countIf(properties.first_in_cohort = true) AS first_markers,
          countIf(properties.first_in_cohort = false) AS subsequent,
          countIf(isNull(properties.first_in_cohort)) AS missing_first,
          countIf(NOT (${installed})) AS missing_install
          FROM events WHERE ${where} AND ${host} AND ${schema} AND ${isClone}
            AND properties.backend = 'imported' HAVING count() > 0`,
        save_fields: rollup(
          "properties.source_kind, properties.save_path",
          `count() AS creations,
           countIf(properties.quality IN ('good','review','retake','unknown')) AS quality_reported,
           countIf(properties.quality = 'unknown') AS quality_unknown,
           countIf(properties.retry_bucket IN ('0','1','2','3_plus')) AS retries_reported,
           countIf(properties.source_kind = 'mic' AND
             properties.rerecord_bucket IN ('0','1','2','3_plus')) AS rerecords_reported,
           countIf(properties.save_path = 'previewed' AND
             isNotNull(properties.first_attempt_accepted)) AS first_decisions,
           countIf(properties.save_path = 'previewed' AND
             properties.first_attempt_accepted = true) AS first_accepted,
           countIf(properties.save_path = 'previewed' AND
             isNotNull(properties.selected_model)) AS explicit_preferences,
           countIf((properties.save_path = 'direct' AND (isNotNull(properties.selected_model)
             OR properties.first_attempt_accepted = true))
             OR (properties.source_kind = 'file' AND isNotNull(properties.rerecord_bucket))) AS inconsistent`,
          `${host} AND ${isClone} AND properties.backend = 'imported'`,
        ),
        cohorts: `WITH origins AS (${firstCreations})
          SELECT ${day("t0")} AS start_day, cohort_reopened, ${count(matureWeek)} AS mature,
            countIf(NOT (${matureWeek})) AS pending,
            countIf(markers > 1) AS multiple_marker_installs,
            sum(markers - marker_times) AS same_time_excess,
            countIf(marker_times > 1) AS multiple_start_times
          FROM origins WHERE ${inReport} GROUP BY start_day, cohort_reopened ORDER BY start_day, cohort_reopened`,
        signals,
        preview_balance: previewBalance,
        coverage: `SELECT count() AS observations, ${count(validCoverage)} AS checks,
          countIf(properties.coverage = 'matched') AS matched,
          countIf(properties.coverage = 'other') AS other,
          ${count(unknownCoverage)} AS unknown,
          count() - ${count(validCoverage)} AS missing_or_invalid,
          ${rate(count(unknownCoverage), count(validCoverage))} AS unknown_rate
          FROM events WHERE ${where} AND ${host} AND ${event("voice_clone_attribution_checked")}
          HAVING count() > 0`,
      },
      [
        "无试听尝试或回执关联键，数量差额仅作诊断，不能逐条判定终态缺失或重放",
        "重复首次标记和里程碑仅为疑点，重开按首个起点的 cohort_reopened 单列",
      ],
    ),
  ],
};
const method = event("voice_creation_method_selected");
const clone = method + " AND properties.method = 'clone'";
const saved = [schema, host, isClone, "properties.backend = 'imported'"].join(" AND ");
const conversion = (start, outcome) =>
  cohort(start, 24, { converted: outcome }, { includeRates: true });

export const dashboard = {
  ...diagnostics,
  version: 4,
  draft: false,
  description: "近 30 天，上海时间。按安装去重，按起始日统计。mature 为完整观察期样本，pending 为未满窗口，converted_installs 为达标数，converted_rate 为达标比例。七日收听合计本期新建克隆音色的正文播放，重开统计单列。无样本时不计算比例。",

  charts: [
    chart("L1", "克隆入口使用率", {
      rate: conversion(method + " AND properties.method IN ('design', 'clone')", clone),
    }),
    chart("L2", "克隆创建成功率", {
      rate: conversion(clone, saved),
    }),
    chart("L3", "试听后保存率", {
      rate: conversion(stage("played"), saved + " AND properties.save_path = 'previewed'"),
    }),
    chart("L4", "保存后七日内正文收听满五分钟的比例", {
      rate: cohort(first, 168, {
        converted: scoped("voice_clone_listening_milestone", "any"),
      }),
    }),
  ],
};

// PostHog display metadata is separate from the tested HogQL source.
export function insightQuery(source) {
  const names = ["start_day", "converted_rate", "converted_installs", "mature", "pending"];
  if (source.query.includes("AS cohort_reopened")) names.push("cohort_reopened");
  return {
    kind: "DataVisualizationNode",
    display: "ActionsTable",
    source,
    tableSettings: {
      columns: names.map((column) => column === "converted_rate"
        ? { column, settings: { formatting: { style: "percent", decimalPlaces: 1 } } }
        : { column }),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(process.argv.includes("--diagnostics") ? diagnostics : dashboard, null, 2));

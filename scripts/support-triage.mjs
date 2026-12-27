import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const project = "844644";
const list = "conversations-tickets-list";
const messages = "conversations-tickets-messages-retrieve";
const note = "conversations-tickets-reply-create";
const active = ["new", "open", "pending", "on_hold"];
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const usage = `node scripts/support-triage.mjs list | overdue [hours] | prepare NUMBER
  preview NUMBER  (JSON on stdin)
  note NUMBER APPROVAL  (JSON on stdin)
  check NUMBER REVISION
详见 docs/support-triage.md。仅 note 允许写入团队私有备注。`;

class Stop extends Error {}
function requireSafe(ok, message = "工单响应不完整或不匹配，已停止。") {
  if (!ok) throw new Stop(message);
}

export function hog(tool, input, dryRun = false) {
  requireSafe([list, messages, note].includes(tool));
  if (tool === note) {
    requireSafe(
      input.is_private === true &&
        Object.keys(input).sort().join() === "id,is_private,message",
    );
  }
  const args = [
    "--no-telemetry",
    "--raw",
    "--host",
    "https://us.posthog.com",
    "api",
    "call",
    tool,
    "-",
    "--project-id",
    project,
  ];
  if (dryRun) args.push("--dry-run");
  const result = spawnSync("hog", args, {
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  // Never forward hog output, errors, or JSON parse excerpts to the agent.
  requireSafe(
    result.status === 0 && !result.error,
    "hog 调用失败，请核对安装、权限和连接。",
  );
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Stop("hog 返回值无法校验。");
  }
}

function claim(revision) {
  const root = join(homedir(), ".castglean-support");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try {
    // Atomic even across checkouts. Keep the empty directory on ambiguous failures.
    mkdirSync(join(root, revision), { mode: 0o700 });
  } catch {
    throw new Stop("本机已尝试写入或无法建立防重记录。仅用 check 核实，勿重发。");
  }
}

function pages(call, tool, params) {
  const rows = [];
  const seen = new Set();
  let total;
  for (let page = 0; page < 100; page++) {
    const data = call(tool, { ...params, limit: 50, offset: rows.length });
    const { count, results, next } = data;
    total ??= count;
    requireSafe(Number.isSafeInteger(count) && count === total && Array.isArray(results));
    for (const row of results) {
      requireSafe(typeof row.id === "string" && guid.test(row.id) && !seen.has(row.id));
      seen.add(row.id);
      rows.push(row);
    }
    if (rows.length === count && next === null) return rows;
    requireSafe(
      rows.length < count && results.length && typeof next === "string" && next.length,
    );
    // Never follow a URL from a ticket response.
  }
  throw new Stop("分页超过安全上限，结果不完整。");
}

function tickets(call, number) {
  // The detail endpoint can mark a ticket as read for the team.
  const rows = pages(call, list, {
    channel_source: "widget",
    date_from: "all",
    order_by: "ticket_number",
    ...(number ? { search: String(number) } : { status: active.join(",") }),
  });
  for (const row of rows) {
    requireSafe(
      row.channel_source === "widget" &&
        Number.isSafeInteger(row.ticket_number) &&
        row.ticket_number > 0,
    );
    requireSafe(active.includes(row.status) || (number && row.status === "resolved"));
  }
  if (!number) return rows;
  // A search term may also occur in another ticket's text.
  const exact = rows.filter((row) => row.ticket_number === number);
  requireSafe(exact.length === 1);
  return exact;
}

function thread(call, ticket) {
  const rows = pages(call, messages, { id: ticket.id });
  const waiting = [];
  let previous = -Infinity;
  let count = 0;
  for (const item of rows) {
    const time = Date.parse(item.created_at);
    requireSafe(
      Number.isFinite(time) && time >= previous && typeof item.content === "string",
    );
    previous = time;
    if ("ticket_id" in item) requireSafe(item.ticket_id === ticket.id);
    if (item.is_private === true) {
      requireSafe(["internal_note", "ai_draft"].includes(item.message_type));
      continue;
    }
    requireSafe(item.is_private === false);
    count++;
    if (item.message_type === "customer_message" && item.author_type === "customer") {
      waiting.push(item);
    } else {
      requireSafe(item.message_type === "sent_reply" && item.author_type !== "customer");
      waiting.length = 0;
    }
  }
  requireSafe(count === ticket.message_count);
  if (waiting.length) {
    const last = waiting.at(-1);
    requireSafe(
      Array.from(last.content).slice(0, 500).join("") === ticket.last_message_text,
    );
  }
  return { rows, waiting };
}

// Only literals from these dictionaries leave the process. No regex-redacted free text.
const patterns = {
  privacy: /隐私|泄露|泄漏|密钥|privacy|leak|credential/i,
  loss: /丢失|消失|误删|data loss|lost|disappear/i,
  crash: /崩溃|闪退|卡死|crash|freeze|hangs?\b/i,
  failure: /无法|失败|报错|不能|没声音|fail|error|cannot|can't/i,
  feature: /建议|希望|新增|能否增加|feature|please add|wish/i,
  question: /如何|怎么|请问|how|[?？]/i,
  model: /模型|下载|下载源|model|download/i,
  voice: /音色|声音|克隆|voice|clone/i,
  synthesis: /合成|生成|漏读|断句|配音|synthesi|tts/i,
  playback: /收听|播放|进度|听书|playback|listen|player/i,
  import: /导入|分章|import|chapter/i,
  export: /导出|export/i,
  setup: /安装|更新|启动|install|update|launch/i,
  macOS: /macos|macbook|苹果电脑/i,
  windows: /windows|win1[01]/i,
};
const categories = ["privacy", "bug", "feature", "question", "other"];
const priorities = ["low", "medium", "high", "critical"];

function classify(waiting) {
  const text = waiting.map((m) => m.content).join("\n");
  const signals = Object.keys(patterns).filter((key) => patterns[key].test(text));
  let category = "other";
  if (signals.includes("privacy")) category = "privacy";
  else if (signals.some((key) => ["loss", "crash", "failure"].includes(key)))
    category = "bug";
  else if (signals.includes("feature")) category = "feature";
  else if (signals.includes("question")) category = "question";

  let priority = "medium";
  if (signals.includes("privacy") || signals.includes("loss")) priority = "critical";
  else if (signals.includes("crash")) priority = "high";
  return {
    signals,
    category,
    priority,
    language: /\p{Script=Han}/u.test(text) ? "zh" : "en",
  };
}

function parseDraft(raw) {
  requireSafe(typeof raw === "string" && raw.length <= 4096);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Stop("草稿 JSON 无效。");
  }
  requireSafe(
    data && Object.keys(data).sort().join() === "category,draft,priority,revision",
    "草稿字段不符。",
  );
  const { category, priority, draft } = data;
  requireSafe(
    categories.includes(category) && priorities.includes(priority),
    "分类或优先级无效。",
  );
  requireSafe(
    typeof draft === "string" &&
      draft.trim().length >= 5 &&
      draft.length <= 800 &&
      /^[\p{Script=Han}a-zA-Z0-9 ，。？！、：,.?!'’()（）-]+$/u.test(draft) &&
      !/\d{5}|[a-z0-9]{24}|[a-z0-9]\.[a-z]|https?|密码|密钥|令牌|password|token|secret/i.test(
        draft,
      ),
    "草稿应为简短、安全的中英文纯文本。",
  );
  return data;
}

function marker(revision) {
  return `CastGlean-Draft-v1-${revision}`;
}

function findNote(rows, revision) {
  const matches = rows.filter(
    (m) =>
      m.message_type === "internal_note" &&
      m.is_private === true &&
      m.content.startsWith(marker(revision)),
  );
  requireSafe(matches.length <= 1, "发现重复私有备注，请人工核对。");
  return matches[0];
}

function save(call, reserve, ticket, revision, message) {
  const input = { id: ticket.id, message, is_private: true };
  const plan = call(note, input, true);
  requireSafe(
    plan.valid === true &&
      plan.tool === note &&
      plan.input?.is_private === true &&
      plan.input.id === input.id &&
      plan.input.message === message,
    "hog 未确认私有参数，取消写入。",
  );
  reserve(revision);
  try {
    const receipt = call(note, input);
    requireSafe(
      receipt.is_private === true &&
        receipt.message_type === "internal_note" &&
        receipt.content === message &&
        (!("ticket_id" in receipt) || receipt.ticket_id === ticket.id),
    );
    const saved = findNote(thread(call, ticket).rows, revision);
    requireSafe(saved && saved.id === receipt.id && saved.content === message);
  } catch {
    throw new Stop(
      `写入结果未确认，禁止重发。只读核查请运行 check ${ticket.ticket_number} ${revision}`,
    );
  }
}

export function run(
  args,
  {
    call = hog,
    reserve = claim,
    stdin = () => readFileSync(0, "utf8"),
    now = Date.now(),
  } = {},
) {
  const [command, arg, token] = args;
  if (!args.length || command === "--help") return usage;
  if (command === "list" || command === "overdue") {
    const hours = Number(arg ?? 24);
    requireSafe(
      args.length <= (command === "list" ? 1 : 2) && Number.isFinite(hours) && hours > 0,
      usage,
    );
    const result = [];
    for (const ticket of tickets(call)) {
      const row = { number: ticket.ticket_number, status: ticket.status };
      if (command === "overdue") {
        const { waiting } = thread(call, ticket);
        if (!waiting.length) continue;
        const age = now - Date.parse(waiting[0].created_at);
        if (age < hours * 3600000) continue;
        row.waitMinutes = Math.floor(age / 60000);
      }
      result.push(row);
    }
    return result;
  }

  const number = Number(arg);
  const needsToken = command === "check" || command === "note";
  requireSafe(
    ["prepare", "preview", "check", "note"].includes(command) &&
      args.length === (needsToken ? 3 : 2) &&
      Number.isSafeInteger(number) &&
      number > 0 &&
      String(number) === arg &&
      (!needsToken || /^[a-f0-9]{64}$/.test(token)),
    usage,
  );
  const data = ["preview", "note"].includes(command) ? parseDraft(stdin()) : null;
  const [ticket] = tickets(call, number);
  const { rows, waiting } = thread(call, ticket);
  if (command === "check") {
    return {
      number,
      state: findNote(rows, token) ? "private-note-found" : "not-found",
    };
  }
  requireSafe(active.includes(ticket.status) && waiting.length, "当前工单无需回复。");
  const revision = digest([project, ticket.id, number, waiting.at(-1).id]);
  if (data) requireSafe(data.revision === revision, "工单或最新消息已变化，请重新准备。");
  if (findNote(rows, revision)) return { number, revision, state: "already-noted" };
  if (command === "prepare") return { number, revision, ...classify(waiting) };

  const message = `${marker(revision)}\n分类 ${data.category} · 优先级 ${data.priority}\nAI 回复草稿（仅团队可见，待人工审核）\n${data.draft}`;
  const approval = digest([
    number,
    ticket.status,
    message,
    rows.map((m) => [m.id, m.version, m.content]),
  ]);
  if (command === "preview") return { number, message, approval };
  requireSafe(token === approval, "审核内容或工单已变化，请重新预览。");
  save(call, reserve, ticket, revision, message);
  return { number, revision, state: "verified-private-note" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = run(process.argv.slice(2));
    console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Stop ? error.message : "无法安全处理工单，已停止。");
    process.exitCode = 1;
  }
}

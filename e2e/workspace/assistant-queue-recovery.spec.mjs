import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

const project = "/project/fixture-project?fixture=desktop&analysis=1&subagentControls=1&sessionWork=1";
const input = (page) => page.getByRole("textbox", { name: "工程问题或补充说明" });
const later = (page) => page.getByRole("button", { name: "完成后再做", exact: true });
const switcher = (page) => page.getByRole("button", { name: /^切换会话：/ });

async function openRunning(page) {
  await page.goto(project);
  await openRightView(page, "assistant");
  await input(page).fill("检查章节顺序");
  await input(page).press("Enter");
  await expect(page.getByRole("button", { name: "子任务目录" })).toBeVisible();
}

async function leaveSession(page) {
  await switcher(page).click();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(input(page)).toHaveValue("");
}

async function returnToSession(page) {
  await switcher(page).click();
  await page.getByRole("option", { name: /检查章节顺序/ }).click();
}

for (const committed of [true, false]) {
  test(`an unknown queue add survives switching sessions (committed: ${committed})`, async ({ page }) => {
    await openRunning(page);
    await page.evaluate((committed) => {
      const ipc = window.__TAURI_INTERNALS__;
      const invoke = ipc.invoke;
      window.fixture.attempts = [];
      ipc.invoke = async (cmd, args, ...rest) => {
        if (cmd === "agent_queue_edit" && args.edit.type === "add") {
          const attempts = window.fixture.attempts;
          attempts.push(structuredClone(args.edit.item));
          if (attempts.length === 1) {
            if (committed) {
              const queue = await invoke(cmd, args);
              await invoke(cmd, {
                ...args, revision: queue.revision,
                edit: { type: "add", item: { ...args.edit.item, id: crypto.randomUUID(), text: "下一项" } },
              });
            }
            throw new Error("queue acknowledgement lost");
          }
        }
        if (cmd === "agent_request_status") {
          // The fixture normally exposes only its latest run. Match the native
          // request lookup against the runs actually created by advanceQueued.
          const { input, configuration, expectedProjectRevision, confirmRebind, workspaceContext } = args.request;
          window.fixture.queueLookup = { input, configuration, expectedProjectRevision, confirmRebind, workspaceContext };
          if (committed && !window.fixture.retriedLookup) {
            window.fixture.retriedLookup = true;
            throw new Error("status read unavailable");
          }
          const history = await invoke("agent_history", { sessionId: input.threadId, before: null, limit: 20 });
          return history.runs.find(run => run.id === input.runId) ?? null;
        }
        return invoke(cmd, args, ...rest);
      };
    }, committed);
    await input(page).fill("稍后复核");
    await later(page).click();
    await expect(page.getByRole("alert").filter({ hasText: "未能更新队列" })).toBeVisible();
    await leaveSession(page);
    if (committed) {
      await page.evaluate(async () => {
        window.fixture.settleActivity();
        await window.fixture.advanceQueued();
        await window.fixture.advanceQueued();
      });
    }
    await returnToSession(page);
    await expect(input(page)).toHaveValue("稍后复核");
    const retry = page.getByRole("button", { name: "重试原请求" });
    if (committed) {
      await retry.click();
      await expect(page.getByRole("alert").filter({ hasText: "未能更新队列" })).toBeVisible();
      await expect(input(page)).toHaveValue("稍后复核");
    }
    await retry.click();
    await expect(input(page)).toHaveValue("");
    const { attempts, lookup } = await page.evaluate(() => ({
      attempts: window.fixture.attempts, lookup: window.fixture.queueLookup,
    }));
    const { id, text, ...binding } = attempts[0];
    expect(lookup).toMatchObject({ ...binding, input: { runId: id, messages: [{ content: text }] } });
    expect(attempts).toEqual(committed ? [attempts[0]] : [attempts[0], attempts[0]]);
  });
}

test("a late revision conflict cannot discard a remounted writer's unknown receipt", async ({ page }) => {
  await openRunning(page);
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    const attempts = window.fixture.overlappingAdds = [];
    ipc.invoke = async (cmd, args, ...rest) => {
      if (cmd === "agent_queue_edit" && args.edit.type === "add") {
        attempts.push(args.edit.item.id);
        if (attempts.length === 1) {
          await new Promise(resolve => { window.fixture.releaseOriginalAdd = resolve; });
          try {
            return await invoke(cmd, args);
          } finally {
            window.fixture.originalAddReturned = true;
          }
        }
        await invoke(cmd, args);
        throw new Error("lost acknowledgement from second writer");
      }
      return invoke(cmd, args, ...rest);
    };
  });
  await input(page).fill("仅接收一次");
  await later(page).click();
  await page.waitForFunction(() => !!window.fixture.releaseOriginalAdd);
  await leaveSession(page);
  await returnToSession(page);
  const retry = page.getByRole("button", { name: "重试原请求" });
  await retry.click();
  await expect(page.getByRole("alert").filter({ hasText: "未能更新队列" })).toBeVisible();
  await page.evaluate(() => window.fixture.releaseOriginalAdd());
  await page.waitForFunction(() => window.fixture.originalAddReturned);
  await retry.click();
  await expect(input(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: /待发送 · 1/ })).toBeVisible();
  const attempts = await page.evaluate(() => window.fixture.overlappingAdds);
  expect(attempts).toEqual([attempts[0], attempts[0]]);
});

test("a delayed queue add only clears the submitted composer draft", async ({ page }) => {
  await openRunning(page);
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (cmd, args, ...rest) => {
      const result = await invoke(cmd, args, ...rest);
      if (cmd === "agent_queue_edit" && args.edit.type === "add")
        await new Promise(resolve => { window.fixture.releaseQueueAdd = resolve; });
      return result;
    };
  });
  await input(page).fill("排队原稿");
  await later(page).click();
  await page.waitForFunction(() => !!window.fixture.releaseQueueAdd);
  await input(page).fill("新草稿");
  await page.evaluate(() => window.fixture.releaseQueueAdd());
  await expect(page.getByRole("button", { name: /待发送 · 1/ })).toBeVisible();
  await expect(input(page)).toHaveValue("新草稿");
});

test("saving a queued edit preserves typing after submission", async ({ page }) => {
  await openRunning(page);
  await input(page).fill("原稿");
  await later(page).click();
  await page.getByRole("button", { name: /待发送 · 1/ }).click();
  await page.getByRole("button", { name: "编辑待发送消息" }).click();
  const editor = page.getByRole("textbox", { name: "编辑待发送消息" });
  const save = page.getByRole("button", { name: "保存", exact: true });
  await editor.fill("第一次修改");
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (cmd, args, ...rest) => {
      const result = await invoke(cmd, args, ...rest);
      if (cmd === "agent_queue_edit" && args.edit.text === "第一次修改")
        await new Promise(resolve => { window.fixture.releaseQueueSave = resolve; });
      return result;
    };
  });
  await save.click();
  await page.waitForFunction(() => !!window.fixture.releaseQueueSave);
  await editor.fill("继续修改");
  await page.evaluate(() => window.fixture.releaseQueueSave());
  await expect(save).toBeEnabled();
  await expect(editor).toHaveValue("继续修改");
  await save.click();
  await expect(page.getByRole("listitem").filter({ hasText: "继续修改" })).toBeVisible();
});

test("reconnect reloads a queue whose removal notification was missed", async ({ page }) => {
  await openRunning(page);
  await input(page).fill("待发送项");
  await later(page).click();
  const queued = page.getByRole("button", { name: /待发送 · 1/ });
  await expect(queued).toBeVisible();
  await page.evaluate(async () => {
    const { args } = window.fixture.calls.find(c => c.command === "agent_queue_edit");
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const queue = await invoke("agent_queue", { sessionId: args.sessionId });
    await invoke("agent_queue_edit", {
      sessionId: args.sessionId, revision: queue.revision, edit: { type: "remove", id: args.edit.item.id },
    });
    window.fixture.resetAgent();
  });
  await expect(queued).toHaveCount(0);
});

test("a manual run after reopening a finished queued run keeps its subscription", async ({ page }) => {
  await openRunning(page);
  await input(page).fill("排队消息");
  await later(page).click();
  await expect(input(page)).toHaveValue("");
  await leaveSession(page);
  await page.evaluate(async () => {
    window.fixture.settleActivity();
    await window.fixture.advanceQueued();
  });
  await returnToSession(page);
  await expect(page.getByText("已处理排队消息。", { exact: true })).toBeVisible();
  const historyReads = () => page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_history").length);
  const before = await historyReads();
  await input(page).fill("手动请求");
  await input(page).press("Enter");
  await expect(input(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await historyReads()).toBe(before);
});

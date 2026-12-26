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

for (const [committed, switchSession] of [[true, false], [false, false], [true, true], [false, true]]) {
  test(`retry after lost queue acknowledgement (committed: ${committed}, switch: ${switchSession})`, async ({ page }) => {
    await openRunning(page);
    await page.evaluate((committed) => {
      const ipc = window.__TAURI_INTERNALS__;
      const invoke = ipc.invoke;
      const attempts = window.fixture.attempts = [];
      ipc.invoke = async (cmd, args, ...rest) => {
        if (cmd === "agent_queue_edit" && args.edit.type === "add") {
          attempts.push(structuredClone(args.edit.item));
          if (attempts.length === 1) {
            if (committed) await invoke(cmd, args, ...rest);
            throw new Error("queue acknowledgement lost");
          }
        }
        return invoke(cmd, args, ...rest);
      };
    }, committed);
    await input(page).fill("稍后复核");
    await later(page).click();
    await expect(page.getByRole("alert").filter({ hasText: "未能更新队列" })).toBeVisible();
    if (switchSession) {
      await leaveSession(page);
      await returnToSession(page);
    }
    await expect(input(page)).toHaveValue("稍后复核");
    await later(page).click();
    await expect(input(page)).toHaveValue("");
    const attempts = await page.evaluate(() => window.fixture.attempts);
    if (switchSession) {
      await expect(page.getByRole("button", { name: /待发送 · 1$/ })).toBeVisible();
    }
    expect(attempts).toEqual(committed ? [attempts[0]] : [attempts[0], attempts[0]]);
  });
}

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

test("saving a queued edit locks the editor until acknowledgement", async ({ page }) => {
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
  await expect(editor).not.toBeEditable();
  await expect(save).toBeDisabled();
  await page.evaluate(() => window.fixture.releaseQueueSave());
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: "第一次修改" })).toBeVisible();
});

test("window focus reloads a queue whose removal notification was missed", async ({ page }) => {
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
    window.dispatchEvent(new Event("focus"));
  });
  await expect(queued).toHaveCount(0);
});

test("a manual run after reopening a finished queued run receives completion", async ({ page }) => {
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
  await input(page).fill("手动请求");
  await input(page).press("Enter");
  await expect(input(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  await page.evaluate(() => window.fixture.settleActivity());
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0);
  await expect(page.getByText("已处理排队消息。", { exact: true })).toBeVisible();
});

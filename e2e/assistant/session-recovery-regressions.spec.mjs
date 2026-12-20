import { openRightView } from "../chapter-task.mjs";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

async function open(browser, scenario) {
  const page = await browser.newPage();
  await page.goto(`http://localhost:1437/__agent-session-regressions?scenario=${scenario}`);
  await expect(page.getByLabel("当前会话")).toHaveText("session");
  return page;
}

for (const live of [false, true]) {
  test(`upward history paging preserves the visible message (live: ${live})`, async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 560 });
    await page.goto("/__agent-session-regressions?scenario=paging" + (live ? "&live=1" : ""));
    const log = page.getByRole("log");
    const line = log.getByText("问题 20", { exact: true });
    await expect(line).toBeAttached();
    await expect.poll(() => log.evaluate(el => el.scrollTop)).toBeGreaterThan(300);
    const initialSubscriptions = await page.evaluate(() => window.agentRegression.calls.filter(c => c === "agent_subscribe").length);
    const before = await line.evaluate(el => {
      const log = el.closest('[role="log"]');
      log.scrollTop = 48;
      return el.getBoundingClientRect().y;
    });
    const old = log.getByText("最早的问题", { exact: true });
    await expect(old).toHaveCount(1);
    await expect.poll(async () => Math.abs(await line.evaluate(el => el.getBoundingClientRect().y) - before)).toBeLessThanOrEqual(1);
    await expect(log.getByRole("button", { name: "加载更早的消息" })).toHaveCount(0);
    if (live) expect(await page.evaluate(() => window.agentRegression.calls.filter(c => c === "agent_subscribe").length)).toBe(initialSubscriptions);
  });
}

test("the session popover creates and switches conversations with the keyboard", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "history");
  const switcher = page.getByRole("button", { name: /^切换会话：/ });
  const palette = page.getByRole("dialog", { name: "切换会话", exact: true });
  await expect(switcher).toHaveText("已有会话");
  await switcher.click();
  await palette.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(palette).toBeHidden();
  await expect(page.getByLabel("当前会话")).not.toHaveText("session");
  await switcher.click();
  const search = palette.getByRole("combobox", { name: "搜索会话" });
  await expect(search).toBeFocused();
  await search.fill("无匹配结果");
  await expect(page.getByText("未找到会话")).toBeVisible();
  await search.fill("已有");
  await expect(palette.getByRole("option", { name: "已有会话", exact: true })).toBeVisible();
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(palette).toBeHidden();
  await expect(switcher).toBeFocused();
  await expect(page.getByLabel("当前会话")).toHaveText("session");
  await switcher.click();
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(palette).toBeHidden();
  await expect(switcher).toBeFocused();
  expect(await page.evaluate(() => window.agentRegression.calls.filter(c => c === "agent_start"))).toEqual([]);
});

test("abandoning an unaccepted answer rebuilds authoritative interrupts and preserves its draft", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "interrupt");
  const answer = page.getByRole("textbox", { name: "请补充章节范围" });
  const submit = page.getByRole("button", { name: "提交回答并继续任务" });
  await expect(submit).toBeEnabled();
  await answer.fill("第一至第三章");
  await submit.click();
  await page.getByRole("button", { name: "核对原请求", exact: true }).click();
  await page.getByRole("button", { name: "再次核对后停止恢复" }).click();
  await page.getByRole("button", { name: "我已了解" }).click();
  await expect(answer).toHaveValue("第一至第三章");
  await expect(submit).toBeEnabled();
  const calls = await page.evaluate(() => window.agentRegression.calls);
  expect(calls.filter(c => c === "agent_start")).toHaveLength(1);
  expect(calls.filter(c => c === "agent_history")).toHaveLength(2);
  expect(calls.filter(c => c === "agent_subscribe")).toHaveLength(2);
  expect(calls).not.toContain("agent_cancel");
});

test("rereading a session with an open question retains the reply and restores the answer action", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "interrupt&olderReadFailure=1");
  const reply = page.getByRole("log").locator('[data-slot="aui_assistant-message-root"]').first();
  const previous = await reply.elementHandle();
  const answer = page.getByRole("textbox", { name: "请补充章节范围" });
  await answer.fill("第二章");
  await page.getByRole("button", { name: "加载更早的消息" }).click();
  const reread = page.getByRole("button", { name: "重新读取会话" });
  const subscriptions = () => page.evaluate(() =>
    window.agentRegression.calls.filter(command => command === "agent_subscribe").length);
  const initialSubscriptions = await subscriptions();
  await reread.click();
  await expect.poll(subscriptions).toBe(initialSubscriptions + 1);
  await expect(reread).toHaveCount(0);
  await expect(answer).toHaveValue("第二章");
  await page.getByRole("button", { name: "提交回答并继续任务" }).click();
  await expect.poll(() => page.evaluate(() =>
    window.agentRegression.submissions.map(({ request }) => request.input.resume),
  )).toEqual([[{ interruptId: "question", status: "resolved", payload: "第二章" }]]);
  await expect(answer).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  expect(await previous.evaluate(node => node.isConnected)).toBe(true);
});

test("a root professional task stops from the composer toolbar", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "stop");
  await page.setViewportSize({ width: 340, height: 600 });
  const stop = page.locator('[data-action="agent-stop"]');
  await expect(stop).toHaveCount(1);
  await expect(page.locator("[data-composer-toolbar]").locator(stop)).toBeVisible();
  await expect(stop).toHaveAccessibleName("停止生成");
  const send = page.getByRole("button", { name: "发送", exact: true });
  await expect(send).toHaveCount(0);
  const stopPosition = await stop.boundingBox();
  await stop.click();
  await expect(stop).toHaveAccessibleName("正在停止");
  await expect(stop).toBeDisabled();
  expect(await page.evaluate(() => window.agentRegression.calls.filter(c => c === "agent_cancel"))).toHaveLength(1);
  await page.evaluate(() => window.agentRegression.finishCancellation());
  await expect(stop).toHaveCount(0);
  await expect(send).toBeVisible();
  expect(await send.boundingBox()).toEqual(stopPosition);
});

for (const locale of ["zh", "en"]) {
  test(`retry clears the previous execution error and shows a new failure only if it occurs (${locale})`, async ({ page }) => {
    const english = locale === "en";
    if (english) await page.setViewportSize({ width: 380, height: 600 });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`/__agent-session-regressions?scenario=retry&locale=${locale}&theme=${english ? "dark" : "light"}`);
    const retry = page.getByRole("button", { name: english ? "Retry execution" : "重试执行", exact: true });
    const error = page.getByText("请求失败", { exact: true });
    const stop = page.getByRole("button", { name: english ? "Stop generating" : "停止生成", exact: true });
    await expect(error).toBeVisible();
    await retry.click();
    await expect(stop).toBeVisible();
    await expect(error).toBeHidden();
    await expect(retry).toBeHidden();
    await page.evaluate(() => window.agentRegression.finishRetry("failed"));
    await expect(stop).toBeHidden();
    await expect(error).toBeVisible();
    await retry.click();
    await expect(stop).toBeVisible();
    await expect(error).toBeHidden();
    await page.evaluate(() => window.agentRegression.finishRetry("succeeded"));
    await expect(stop).toBeHidden();
    await expect(error).toBeHidden();
    await expect(page.getByText("检查分章", { exact: true })).toHaveCount(1);
    const inputs = await page.evaluate(() =>
      window.agentRegression.submissions.map(({ request }) => request.input),
    );
    expect(inputs).toHaveLength(2);
    expect(inputs[0].forwardedProps).toEqual({ retryRunId: "run" });
    expect(inputs[1].forwardedProps).toEqual({ retryRunId: inputs[0].runId });
    expect(pageErrors).toEqual([]);
  });
}

test("a failed run that needs resync keeps the existing reply mounted", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "retry&longReply=1");
  const retry = page.getByRole("button", { name: "重试执行", exact: true });
  await retry.click();
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  const log = page.getByRole("log");
  const reply = log.getByText("🙂", { exact: true });
  const existingReply = await reply.elementHandle();
  await log.evaluate((node) => node.scrollTo({ top: 120, behavior: "instant" }));
  await expect.poll(() => log.evaluate((node) => node.scrollTop)).toBe(120);
  await page.evaluate(() => window.agentRegression.finishRetry("failed", { resync: true }));
  await expect(page.getByText("请求失败", { exact: true })).toBeVisible();
  await expect(page.getByRole("log").locator('[data-slot="error-state"]')).toHaveCount(1);
  await expect(page.getByText("task_failed", { exact: true })).toHaveCount(0);
  await expect(reply).toHaveCount(1);
  expect(await existingReply.evaluate((node) => node.isConnected)).toBe(true);
  await expect.poll(() => log.evaluate((node) => node.scrollTop)).toBe(120);
  const calls = await page.evaluate(() => window.agentRegression.calls);
  expect(calls.filter((call) => call === "agent_history")).toHaveLength(2);
  expect(calls.filter((call) => call === "agent_start")).toHaveLength(1);
});

test("an unconfirmed subscription failure offers only read recovery", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "retry&locale=en&theme=dark");
  await page.setViewportSize({ width: 380, height: 600 });
  await page.getByRole("button", { name: "Retry execution", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop generating", exact: true })).toBeVisible();
  const reply = page.getByRole("log").getByText("🙂", { exact: true });
  const existingReply = await reply.elementHandle();
  await page.evaluate(() => {
    window.agentRegression.failNextSubscription();
    window.agentRegression.finishRetry("succeeded", { resync: true });
  });
  const reread = page.getByRole("button", { name: "Reload conversation", exact: true });
  await expect(reread).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry execution", exact: true })).toHaveCount(0);
  await reread.click();
  await expect(reread).toHaveCount(0);
  await expect(reply).toHaveCount(1);
  expect(await existingReply.evaluate((node) => node.isConnected)).toBe(true);
  const submissions = await page.evaluate(() => window.agentRegression.submissions);
  expect(submissions).toHaveLength(1);
});

test("reopening after a successful retry shows the earlier failed attempt", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "retry-history");
  const replies = page.getByRole("log").locator('[data-role="assistant"]');
  await expect(replies).toHaveCount(2);
  await expect(replies.first()).toContainText("正在读取章节。");
  await expect(replies.first()).toContainText("此尝试未完成，已有内容保留。");
  await expect(replies.last()).toHaveText(/🙂/);
  await expect(page.getByRole("button", { name: "重试执行", exact: true })).toHaveCount(0);
});

test("resync accepts a newly arrived question", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "retry");
  await page.getByRole("button", { name: "重试执行", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  await page.evaluate(() => window.agentRegression.finishRetry("waiting_for_input", { resync: true }));

  const answer = page.getByRole("textbox", { name: "请补充章节范围" });
  await answer.fill("第一章");
  const submit = page.getByRole("button", { name: "提交回答并继续任务" });
  await expect(submit).toBeEnabled();
  await expect(page.getByRole("log").getByText("🙂", { exact: true })).toHaveCount(1);
  await submit.click();
  await expect.poll(() => page.evaluate(() => window.agentRegression.submissions.map(({request}) => request.input.resume))).toEqual([
    undefined,
    [{ interruptId: "question", status: "resolved", payload: "第一章" }],
  ]);
});

const approval = (page) => page.locator('[data-slot="casting-approval"]');
const responses = (page) =>
  page.evaluate(() => window.agentRegression.submissions.map((item) => item.request.input.resume));
const decision = (payload) => [[{ interruptId: "casting-question", status: "resolved", payload }]];

async function expectClickable(control) {
  await expect(control).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      control.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
        );
      }),
    )
    .toBe(true);
}

test("a preview plan is actionable in one click, without expanding task history", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "casting");
  const panel = approval(page);
  await expect(panel).toHaveCount(1);
  await expect(panel.getByRole("group", { name: "试听方案" })).toBeVisible();
  await expect(page.getByRole("button", { name: "返回回答" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /等待确认试听方案/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(panel.getByRole("textbox")).toHaveCount(0);
  await expect(panel.getByRole("checkbox", { name: "甲" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "乙" })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "丙" })).toBeDisabled();
  await expect(panel.getByRole("checkbox", { name: "丙" })).not.toBeChecked();
  expect(await responses(page)).toHaveLength(0);
  await panel.getByRole("button", { name: "生成 2 条试听" }).click();
  await expect
    .poll(() => responses(page))
    .toEqual(
      decision({
        decision: "approve",
        items: [
          { id: "one", text: "原文甲" },
          { id: "two", text: "原文乙" },
        ],
      }),
    );
});

test("while checking models only new synthesis waits for the inventory", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "casting&holdModelList=1");
  const group = approval(page);
  const generate = group.getByRole("button", { name: "生成 2 条试听" });
  await expect(group.getByText("正在读取模型目录…")).toBeVisible();
  await expect(group.getByText("此模型尚未就绪")).toHaveCount(0);
  await expect(generate).toBeDisabled();
  await group.getByRole("button", { name: "修改甲的试听文本" }).click();
  await group.getByRole("textbox", { name: "甲的试听文本" }).fill("先编辑");
  await group.getByRole("button", { name: "保存文本" }).click();
  await group.getByRole("button", { name: "退回方案" }).click();
  await expect(group.getByRole("button", { name: "确认退回" })).toBeEnabled();
  await group.getByRole("button", { name: "取消", exact: true }).click();
  await expect(generate).toBeDisabled();
  await page.evaluate(() => window.agentRegression.deliverModels());
  await expect(generate).toBeEnabled();
  await expect(group.getByText("先编辑")).toBeVisible();
  expect(await responses(page)).toHaveLength(0);
});

test("an accepted approval stays busy until its next session frame", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "casting&holdAcceptedApproval=1");
  const group = approval(page);
  const button = group.getByRole("button", { name: "生成 2 条试听" });
  await button.click();
  // The host has accepted the request and subscribed to its continuation.
  // Leave the first frame pending long enough for the UI to paint.
  await page.waitForFunction(() => !!window.agentRegression.deliverApproval);
  await page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(done)),
  ));
  await expect(page.getByText(/请先确认助手模型|正在恢复方案|核对原请求/)).toHaveCount(0);
  await expect(button).toBeDisabled();
  await expect(group.locator('fieldset[aria-busy="true"]')).toHaveCount(1);
  await page.evaluate(() => window.agentRegression.deliverApproval());
  await expect(group).toHaveCount(0);
  expect(await responses(page)).toHaveLength(1);
});

test("only an unconfirmed approval offers recovery and retains the selected draft", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "casting&holdApproval=1");
  await page.setViewportSize({ width: 310, height: 650 });
  const group = approval(page);
  await group.getByRole("checkbox", { name: "甲" }).uncheck();
  const button = group.getByRole("button", { name: "生成 1 条试听" });
  await button.click();
  await expect.poll(() => responses(page)).toHaveLength(1);
  await expect(button).toBeDisabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText(/请先确认助手模型|正在恢复方案|核对原请求/)).toHaveCount(0);
  await page.evaluate(() => window.agentRegression.loseReply());
  const check = group.getByRole("button", { name: "核对原请求" });
  await expectClickable(check);
  await expect(page.getByRole("button", { name: "重试执行" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重试原请求" })).toHaveCount(0);
  await check.click();
  const stop = group.getByRole("button", { name: "再次核对后停止恢复" });
  await expectClickable(stop);
  await stop.click();
  await group.getByRole("button", { name: "我已了解" }).click();
  await expect(button).toBeEnabled();
  await expect(group.getByRole("checkbox", { name: "甲" })).not.toBeChecked();
  expect(await responses(page)).toHaveLength(1);
});

test("shared words display once, editing one voice does not edit another", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "casting&sharedPassage=1");
  await page.setViewportSize({ width: 310, height: 650 });
  const group = approval(page);
  const original = "潮声穿过夜色，".repeat(15);
  await expect(group.locator("[data-audition-text]")).toHaveText(original);
  const generate = group.getByRole("button", { name: "生成 2 条试听" });
  await expectClickable(generate);
  await group.getByRole("button", { name: "展开试听文本" }).click();
  await expectClickable(generate);
  const editA = group.getByRole("button", { name: "修改甲的试听文本" });
  await editA.click();
  const words = group.getByRole("textbox", { name: "甲的试听文本" });
  await expect(words).toBeFocused();
  await words.fill("此处只改甲");
  await group.getByRole("button", { name: "保存文本" }).click();
  await expect(editA).toBeFocused();
  await expect(group.getByText("此处只改甲")).toBeVisible();
  await group.getByRole("button", { name: "修改乙的试听文本" }).click();
  await expect(group.getByRole("textbox", { name: "乙的试听文本" })).toHaveValue(original);
  await group.getByRole("button", { name: "取消", exact: true }).click();
  await editA.click();
  await group.getByRole("button", { name: "恢复原文" }).click();
  await expect(words).toHaveValue(original);
  await group.getByRole("button", { name: "取消", exact: true }).click();
  await expect(group.getByText("此处只改甲")).toBeVisible();
  expect(await responses(page)).toHaveLength(0);
});

test("unavailable approval still permits reading the frozen audition text", async ({ flowBrowser }) => {
  const page = await open(flowBrowser, "casting&sharedPassage=1&blockedApproval=1");
  await page.setViewportSize({ width: 310, height: 610 });
  const group = approval(page);
  await expect(group.getByRole("checkbox", { name: "甲" })).toBeDisabled();
  await expect(group.getByRole("button", { name: "退回方案" })).toBeDisabled();
  await expect(group.getByRole("button", { name: "生成 2 条试听" })).toBeDisabled();
  await group.getByRole("button", { name: "展开试听文本" }).click();
  await expect(group.getByRole("button", { name: "收起试听文本" })).toBeVisible();
  expect(await responses(page)).toHaveLength(0);
});

test("casting approval submits only the selected edited previews and retains drafts on failure", async ({
  flowBrowser,
}) => {
  const page = await open(flowBrowser, "casting");
  await page.setViewportSize({ width: 380, height: 600 });
  const group = approval(page);
  const steps = page.getByRole("button", { name: /等待确认试听方案/ });
  await steps.click();
  await expect(page.locator('[data-slot="todo-list"] li[data-status="waiting"]')).toContainText(
    "确认试听方案",
  );
  await expect(group).toHaveCount(1);
  const a = group.getByRole("checkbox", { name: "甲" });
  const b = group.getByRole("checkbox", { name: "乙" });
  await a.press("ArrowDown");
  await expect(b).toBeFocused();
  await b.press("Space");
  await expect(b).not.toBeChecked();
  await expect(group.getByRole("textbox")).toHaveCount(0);
  await group.getByRole("button", { name: "修改甲的试听文本" }).click();
  const text = group.getByRole("textbox", { name: "甲的试听文本" });
  const save = group.getByRole("button", { name: "保存文本" });
  await text.fill(" ");
  await expect(save).toBeDisabled();
  await text.fill("🪶".repeat(501));
  await expect(save).toBeDisabled();
  await text.fill("🪶".repeat(500));
  await expect(save).toBeEnabled();
  await text.fill("获批文本");
  await save.click();
  const trigger = group.locator("[data-casting-approval-trigger]");
  await trigger.click();
  await expect(a).toBeHidden();
  await trigger.press("Enter");
  await expect(a).toBeChecked();
  await expect(b).not.toBeChecked();
  await group.getByRole("button", { name: "生成 1 条试听" }).click();
  await expect
    .poll(() => responses(page))
    .toEqual(decision({ decision: "approve", items: [{ id: "one", text: "获批文本" }] }));
  await expect(group.getByRole("alert")).toBeVisible();
  await expect(group.getByText("获批文本")).toBeVisible();
  await expect(b).not.toBeChecked();
});

for (const locale of ["zh", "en"]) {
  for (const theme of ["light", "dark"]) {
    test(`casting approval keeps actions reachable for 32 candidates in ${locale} ${theme}`, async ({
      flowBrowser,
    }) => {
      const page = await open(flowBrowser, `casting&longBatch=1&locale=${locale}&theme=${theme}`);
      await page.setViewportSize({ width: 310, height: 560 });
      const group = approval(page);
      const english = locale === "en";
      const approve = group.getByRole("button", {
        name: english ? "Generate 32 previews" : "生成 32 条试听",
      });
      const reject = group.getByRole("button", { name: english ? "Return plan" : "退回方案" });
      await expectClickable(approve);
      await expectClickable(reject);
      await expect(group.getByRole("checkbox")).toHaveCount(32);
      await group.getByRole("checkbox").last().scrollIntoViewIfNeeded();
      await expectClickable(approve);
      expect(await group.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      await group.getByRole("button", { name: english ? "Clear selection" : "取消全选" }).click();
      await expect(group.locator("[data-answer-focus]")).toBeDisabled();
      await group.getByRole("button", { name: english ? "Select all" : "全选", exact: true }).click();
      await expect(approve).toBeEnabled();
      await page.reload();
      await expectClickable(approve);
      await reject.click();
      await expect(group.getByRole("textbox")).toBeFocused();
      expect(await responses(page)).toHaveLength(0);
      await group.getByRole("textbox").fill("更自然的旁白");
      await group.getByRole("button", { name: english ? "Send back" : "确认退回" }).click();
      await expect
        .poll(() => responses(page))
        .toEqual(decision({ decision: "reject", feedback: "更自然的旁白" }));
    });
  }
}

test("retry only offers the interrupted voices and can finish without new synthesis", async ({
  flowBrowser,
}) => {
  const page = await open(flowBrowser, "casting&retryCasting=1");
  const group = approval(page);
  await expect(group.getByRole("button", { name: "重试 2 条" })).toBeEnabled();
  await expect(group.getByRole("button", { name: "退回方案" })).toHaveCount(0);
  await group.getByRole("button", { name: "跳过并发布建议" }).click();
  await expect.poll(() => responses(page)).toEqual(decision({ decision: "reject", feedback: "" }));
});

test("a refreshed model can be explicitly included without undoing other choices", async ({
  flowBrowser,
}) => {
  const page = await open(flowBrowser, "casting");
  const group = approval(page);
  const third = group.getByRole("checkbox", { name: "丙" });
  await group.getByRole("checkbox", { name: "甲" }).uncheck();
  await group.getByRole("button", { name: "重新检查模型" }).click();
  await expect(third).toBeEnabled();
  await expect(third).not.toBeChecked();
  await expect(group.getByRole("checkbox", { name: "甲" })).not.toBeChecked();
  await third.check();
  await group.getByRole("button", { name: "生成 2 条试听" }).click();
  await expect
    .poll(() => responses(page))
    .toEqual(
      decision({
        decision: "approve",
        items: [
          { id: "two", text: "原文乙" },
          { id: "three", text: "原文丙" },
        ],
      }),
    );
});

test("a stricter refreshed limit keeps the draft and permits restoring the original", async ({
  flowBrowser,
}) => {
  const page = await open(flowBrowser, "casting&shorterDesignLimit=1");
  const group = approval(page);
  const edit = group.getByRole("button", { name: "修改乙的试听文本" });
  const words = group.getByRole("textbox", { name: "乙的试听文本" });
  const save = group.getByRole("button", { name: "保存文本" });
  await edit.click();
  await words.fill("字".repeat(11));
  await save.click();
  await group.getByRole("button", { name: "重新检查模型" }).click();
  await expect(group.getByText(/1 到 10 个字/)).toBeVisible();
  await expect(group.getByRole("button", { name: "生成 2 条试听" })).toBeDisabled();
  await edit.click();
  await expect(words).toHaveValue("字".repeat(11));
  await expect(save).toBeDisabled();
  await group.getByRole("button", { name: "恢复原文" }).click();
  await expect(words).toHaveValue("原文乙");
  await save.click();
  await expect(group.getByRole("button", { name: "生成 2 条试听" })).toBeEnabled();
  expect(await responses(page)).toHaveLength(0);
});

test("the open plan follows model availability and the designer's own character limit", async ({
  flowBrowser,
}) => {
  const page = await open(flowBrowser, "casting");
  const group = approval(page);
  await expect(group.getByText("Qwen 3 · CPU")).toBeVisible();
  await group.getByRole("button", { name: "修改乙的试听文本" }).click();
  const text = group.getByRole("textbox", { name: "乙的试听文本" });
  const save = group.getByRole("button", { name: "保存文本" });
  await text.fill("字".repeat(121));
  await expect(save).toBeDisabled();
  await expect(text).toHaveAccessibleDescription(/120/);
  await text.fill("字".repeat(120));
  await save.click();
  await page.evaluate(() => window.agentRegression.removeModel());
  await expect(group.getByRole("checkbox", { name: "甲" })).toBeDisabled();
  await expect(group.getByRole("button", { name: "生成 1 条试听" })).toBeEnabled();
  await group.getByRole("button", { name: "生成 1 条试听" }).click();
  await expect
    .poll(() => responses(page))
    .toEqual(decision({ decision: "approve", items: [{ id: "two", text: "字".repeat(120) }] }));
});

// In-card domain operations: result surfaces render beside the call, outside
// the collapsed tool content, and adopt through the owning domain commands.
async function openDesktop(page, params) {
  await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&${params}`);
}

test("approved casting progress stays beside the original tool call once", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card&castingProgress=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const workflow = page.locator('[data-slot="casting-plan"]');
  const toggle = workflow.getByRole("button", { name: /正在生成试听/ });
  await expect(workflow).toHaveCount(1);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toContainText("1/3");
  await expect(workflow.getByText("1 条试听未能生成", {exact:true})).toBeVisible();
  await toggle.click();
  const list = workflow.locator('[data-slot="todo-list"]');
  await expect(list.locator('li[data-status="active"]')).toContainText("已处理 1/3 条试听");
  await expect(list.getByText(/1 条试听未能生成/)).toBeVisible();
  const original = await list.elementHandle();
  await page.evaluate(() => window.fixture.finishCasting());
  await expect(workflow).toHaveCount(1);
  await expect(workflow.getByRole("button", { name: /选角建议已保存/ })).toHaveAttribute("aria-expanded", "true");
  await expect(list.locator('li[data-status="done"]')).toHaveCount(4);
  await expect(list.getByText(/已处理 3\/3 条试听/)).toBeVisible();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  await input.fill("下一条消息");
  await input.press("Enter");
  await expect(page.getByText("已收到下一条消息。")).toBeVisible();
  await expect(workflow).toHaveCount(1);
  await expect(list.getByText(/已处理 3\/3 条试听/)).toBeVisible();
  await page.evaluate(() => window.fixture.resetAgent());
  await expect(workflow).toHaveCount(1);
  const saved = workflow.getByRole("button", { name: /选角建议已保存/ });
  if ((await saved.getAttribute("aria-expanded")) === "false") {
    await saved.click();
  }
  await expect(list.getByText(/已处理 3\/3 条试听/)).toBeVisible();
});

test("a continued audition has one progress row across approval and replay", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card&castingProgress=1&continuedCasting=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const log = page.getByRole("log");
  const workflow = log.locator('[data-slot="casting-plan"]');
  await expect(log.getByText("已批准选中的试听。")).toBeVisible();
  await expect(workflow).toHaveCount(1);
  await expect(workflow.getByRole("button")).toContainText("1/3");
  await expect(log.getByText(/propose_auditions|已执行 1 步|工作中/)).toHaveCount(0);
  await page.evaluate(() => window.fixture.finishCasting());
  await expect(log.locator("[data-casting-review]")).toHaveCount(1);
  await page.evaluate(() => window.fixture.resetAgent());
  await expect(workflow).toHaveCount(1);
  await expect(workflow.getByRole("button")).toContainText("3/3");
  await expect(log.locator('[data-slot="reply-status"]')).toHaveCount(0);
});

test("casting review adopts a binding inside the card", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const review = page.locator("[data-casting-review]");
  await expect(review).toBeVisible();
  const narrator = review.getByRole("region", { name: "旁白" });
  const adopt = narrator.getByRole("button", { name: "采用", exact: true });
  await adopt.click();
  await expect.poll(() => page.evaluate(() => window.fixture.castWrites)).toBe(1);
  await expect(review.getByRole("status").filter({ hasText: "当前绑定" })).toBeVisible();
});

test("an assistant adoption refreshes chapter checks without leaving the result", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card&groupSpeech=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await page.evaluate(() => {
    window.fixture.generationBlockers = [
      { kind: "missing_binding", count: 1, line: 1, characterId: "character-a", characterName: "阿岚" },
    ];
    window.fixture.changeBookAudio("fixture-project", { kind: "mode", value: "multi_role" });
  });
  await bar.getByRole("button", { name: "生成前检查", exact: true }).click();
  await expect(page.getByRole("heading", { name: /缺少音色/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const target = page.locator("[data-casting-review]").getByRole("region", { name: "阿岚" });
  const checks = () =>
    page.evaluate(
      () => window.fixture.calls.filter(({ command }) => command === "chapter_audio_check").length,
    );
  await expect(target).toBeVisible();
  const before = await checks();
  await page.evaluate(() => {
    window.fixture.generationBlockers = [];
  });
  await target.getByRole("button", { name: "采用", exact: true }).click();
  await expect(target.getByRole("status").filter({ hasText: "当前绑定" })).toBeVisible();
  await expect.poll(checks).toBeGreaterThan(before);
  await expect(input).toBeVisible();
  await expect(bar).not.toContainText(/缺少音色|生成条件待处理/);
});

test("a saved binding with a failed read can refresh without sending another write", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const target = page.locator("[data-casting-review]").getByRole("region", { name: "旁白" });
  const adopt = target.getByRole("button", { name: "采用", exact: true });
  await expect(adopt).toBeEnabled();
  await page.evaluate(() => {
    window.fixture.failBindingRead = true;
  });
  await adopt.click();
  await expect(target.getByText("操作已保存，结果读取失败。")).toBeVisible();
  await expect(adopt).toBeDisabled();
  await page.evaluate(() => {
    window.fixture.failBindingRead = false;
  });
  await target.getByRole("button", { name: "重新读取结果" }).click();
  await expect(target.getByRole("status").filter({ hasText: "当前绑定" })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.castWrites)).toBe(1);
});

test("casting review returns to the assistant beside the character detail", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card");
  await page.getByRole("button", { name: "工程角色", exact: true }).click();
  const detail = page.locator('[data-slot="character-detail"]');
  await detail.getByText("声音画像", {exact:true}).click();
  const profile = detail.getByRole("textbox");
  await profile.fill("保留旁白画像草稿");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  await page.getByRole("button", { name: "在角色中心打开" }).click();
  await input.fill("保留助手草稿");
  const back = page.getByRole("button", { name: "返回 AI 助手", exact: true });
  await back.click();
  await expect(back).toBeHidden();
  await expect(profile).toHaveValue("保留旁白画像草稿");
  await expect(input).toHaveValue("保留助手草稿");
});

test("casting card reports an in-place adopt conflict honestly", async ({ page }) => {
  await openDesktop(page, "agentScenario=casting-card&failCastAdopt=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const review = page.locator("[data-casting-review]");
  const narrator = review.getByRole("region",{name:"旁白"});
  await narrator.getByRole("button", { name: "采用", exact:true }).click();
  const conflict = review.getByText("操作未保存，请刷新后重试。已有结果保留。");
  await expect(conflict).toBeVisible();
  await review.getByRole("button", { name: "重新读取结果" }).click();
  await expect(conflict).toBeHidden();
  await expect(narrator.getByRole("button", { name: "采用", exact:true })).toBeEnabled();
});

test("split proposal adopts and recovers in the card without opening the dialog", async ({ page }) => {
  await openDesktop(page, "agentScenario=result&proposalState=pending");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("检查分章");
  await input.press("Enter");
  const card = page.locator("[data-split-review-card]");
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "采用方案" }).click();
  await page.evaluate(() => { window.fixture.loseSplitReply = true; });
  await card.getByRole("button", { name: "确认采用" }).click();
  await expect(card.getByText("结构操作结果尚未确认，原请求已保留。")).toBeVisible();
  const retry = page.getByRole("button", { name: "重试原操作", exact: true });
  await expect(retry).toHaveCount(1);
  await retry.click();
  await expect(card.getByText("已采用", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.fixture.splitWrites)).toBe(1);
  await expect(card.getByRole("button", { name: "审阅调整" })).toBeVisible();
});

test("analysis card retries the same candidate command after a lost response", async ({ page }) => {
  await openDesktop(page, "agentScenario=analysis-result&analysisTaskDelegated=1&candidateState=pending");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("分析当前章");
  await input.press("Enter");
  const card = page.locator('[data-analysis-review-card="review-candidate"]');
  await expect(card).toHaveCount(1);
  await page.evaluate(() => { window.fixture.failCandidateSave = true; });
  await card.getByRole("button", { name: "采用候选", exact: true }).click();
  const retry = card.getByRole("button", { name: "重试原操作", exact: true });
  await expect(retry).toBeVisible();
  await page.evaluate(() => { window.fixture.failCandidateSave = false; });
  await retry.click();
  await expect(card.getByText("已采用", { exact: true })).toBeVisible();
  const writes = await page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "chapter_analysis_candidate_process")
    .map(({ args }) => args));
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toMatchObject({ expectedRevision: 1, selected: ["change-1"] });
});

for (const locale of ["zh", "en"]) {
  test(`context compaction keeps chat and uses a message-free action (${locale})`, async ({ page }) => {
    const english = locale === "en";
    await page.setViewportSize({ width: 1024, height: 680 });
    await openDesktop(page, `agentScenario=result&locale=${locale}&theme=${english ? "dark" : "light"}`);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: english ? "Project question or additional details" : "工程问题或补充说明" });
    await input.fill("检查分章");
    await input.press("Enter");
    await expect(page.locator("[data-split-review-card]")).toBeVisible();
    await input.fill("未发送的草稿");
    const usage = page.getByRole("button", { name: english ? "Context usage" : "上下文用量" });
    await usage.focus();
    await usage.press("Enter");
    const compact = page.getByRole("button", { name: english ? "Compact context" : "压缩上下文", exact: true });
    await expect(compact).toBeEnabled();
    await compact.click();
    await expect(page.getByText(english ? "Older turns were compacted. The full chat is still available." : "旧轮次已压缩，完整聊天记录仍可查看。")).toBeVisible();
    await expect(input).toHaveValue("未发送的草稿");
    await expect(page.locator("[data-split-review-card]")).toBeVisible();
    const requests = await page.evaluate(() => window.fixture.calls
      .filter(({ command }) => command === "agent_start")
      .map(({ args }) => args.request.input));
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ messages: [], forwardedProps: { compact: true } });
  });
}

for (const [kind, scenario, action] of [
  ["analysis", "agentScenario=analysis-result&analysisTaskDelegated=1&candidateState=pending", "放弃候选"],
  ["split", "agentScenario=result&proposalState=pending", "放弃"],
]) {
  test(kind + " result menu works by keyboard, restores focus and never writes on Escape", async ({page}) => {
    await page.setViewportSize({width: 1000, height: 612});
    await openDesktop(page, scenario);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", {name:"工程问题或补充说明"});
    await input.fill(kind === "analysis" ? "分析当前章" : "检查分章");
    await input.press("Enter");
    const result = page.locator('[data-slot="assistant-result"]');
    const more = result.getByRole("button",{name:"更多结果操作"});
    const item = page.getByRole("menuitem",{name:action, exact:true});
    await more.press("Enter");
    await expect(item).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(item).toHaveCount(0);
    await expect(more).toBeFocused();
    const saved = () => page.evaluate(() => (window.fixture.splitWrites ?? 0)
      + window.fixture.calls.filter(call => call.command === "chapter_analysis_candidate_process").length);
    expect(await saved()).toBe(0);
    await more.press("Enter");
    if (kind === "analysis") {
      await expect(page.getByRole("menuitem", { name: "重新分析" })).toBeFocused();
      await page.keyboard.press("ArrowDown");
    }
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(saved).toBe(1);
    await expect(result).toContainText("已放弃");
    await expect(more).toHaveCount(0);
  });
}

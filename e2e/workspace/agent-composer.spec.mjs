import { continueAiSplitCheck, openRightView, rightPanelToggle } from "../chapter-task.mjs";
import { expect, test } from "@playwright/test";

const projectUrl = "/project/fixture-project?fixture=desktop&analysis=1";

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`completed turn folds its process above the final answer (${locale}, ${theme})`, async ({ page }) => {
    const english = locale === "en";
    await page.setViewportSize({ width: english ? 380 : 1280, height: 720 });
    await page.goto(`${projectUrl}&subagentControls=1&locale=${locale}&theme=${theme}`);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: english ? "Project question or additional details" : "工程问题或补充说明" });
    await input.fill("核对分章");
    await input.press("Enter");
    const log = page.getByRole("log");
    const header = log.locator('[data-slot="turn-process-trigger"]');
    const phase = log.locator('[data-slot="activity-trigger"]').last();
    await expect(phase).toBeVisible();
    await expect(header).toHaveCount(0);
    await phase.click();
    const tool = log.locator('[data-tool-call-id="read-17"] button');
    await tool.press("Enter");
    await expect(tool).toHaveAttribute("aria-expanded", "true");
    await input.focus();
    await page.evaluate(() => window.fixture.appendActivityReply("核对完毕。\n\n共三处需要复核。"));
    const summary = log.getByText("核对完毕。", { exact: true });
    await expect(summary).toBeVisible();
    const node = await summary.elementHandle();
    await page.evaluate(() => window.fixture.settleActivity());
    await expect(header).toContainText(english ? "Worked for 10m 7s" : "用时 10 分 7 秒");
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await expect(log.locator('[data-slot="error-state"]')).toHaveCount(0);
    await expect(phase).toBeHidden();
    await expect(log.getByText("共三处需要复核。", { exact: true })).toBeVisible();
    await expect(log.locator('[data-slot="reply-status"], [data-slot="live-activity-label"]')).toHaveCount(0);
    expect(await node.evaluate(el => el.isConnected && el.getClientRects().length > 0)).toBe(true);
    await header.press("Enter");
    await expect(tool).toHaveAttribute("aria-expanded", "true");
    await expect(phase).toBeVisible();
    await header.press("Space");
    await expect(header).toBeFocused();
    await expect(tool).toBeHidden();
    await expect(summary).toBeVisible();
  });
}

test("completion keeps a focused step open until the reader folds it", async ({ page }) => {
  await page.goto(`${projectUrl}&subagentControls=1`);
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("检查目录");
  await input.press("Enter");
  const log = page.getByRole("log");
  const phase = log.locator('[data-slot="activity-trigger"]').last();
  await phase.click();
  const step = log.locator('[data-tool-call-id="read-17"] button');
  await step.press("Enter");
  await page.evaluate(() => window.fixture.appendActivityReply("检查完毕。"));
  await expect(log.getByText("检查完毕。")).toBeVisible();
  await page.evaluate(() => window.fixture.settleActivity());
  await expect(log.locator('[data-slot="turn-process-trigger"]')).toHaveAttribute("aria-expanded", "true");
  await expect(step).toBeFocused();
  await expect(step).toHaveAttribute("aria-expanded", "true");
});

test("Enter sends a multiline draft once and leaves IME confirmation alone", async ({ page }) => {
  await page.goto(projectUrl);
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await expect(input).toBeVisible();
  await input.fill("第一行");
  await input.press("End");
  await input.press("Shift+Enter");
  await page.keyboard.insertText("第二行");
  await expect(input).toHaveValue("第一行\n第二行");
  await input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }));
  });
  const starts = () => page.evaluate(() => window.fixture.calls.filter((call) => call.command === "agent_start"));
  expect(await starts()).toHaveLength(0);
  await input.press("Enter");
  await expect.poll(starts).toHaveLength(1);
  expect((await starts())[0].args.request.input.messages.at(-1).content).toBe("第一行\n第二行");
  await expect(input).toHaveValue("");
  const viewport = page.getByRole("log");
  await expect(viewport.getByText("这是解释建议，没有修改已保存分析。")).toBeVisible();
  const composer = input.locator("xpath=ancestor::form");
  const toolbar = composer.locator("[data-composer-toolbar]");
  const [scrollArea, inputBox, toolbarBox, message] = await Promise.all([
    viewport.boundingBox(),
    composer.boundingBox(),
    toolbar.boundingBox(),
    viewport.getByText("这是解释建议，没有修改已保存分析。").boundingBox(),
  ]);
  const trackInset = await viewport.evaluate((el) =>
    parseFloat(getComputedStyle(el).getPropertyValue("--thread-scrollbar-end")),
  );
  expect(trackInset).toBeGreaterThan(0);
  expect(Math.abs(scrollArea.y + scrollArea.height - trackInset - toolbarBox.y)).toBeLessThan(1);
  expect(message.y + message.height).toBeLessThanOrEqual(inputBox.y + 1);
  expect(await page.evaluate(() => {
    const scrollbarWidth = (element) => getComputedStyle(element, "::-webkit-scrollbar").width;
    return [scrollbarWidth(document.querySelector('[role="log"]')), scrollbarWidth(document.querySelector('[data-slot="source-scroll"]'))];
  })).toEqual(["8px", "8px"]);
  await expect(viewport.locator(".aui-thread-viewport-footer")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("the split shortcut reviews local results before sending a normal assistant message", async ({ page }) => {
  await page.goto(projectUrl);
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("/split");
  await expect(page.getByRole("option", { name: "检查分章 /split" })).toBeVisible();
  await input.press("Enter");
  const review = page.getByRole("dialog", { name: "检查分章" });
  await expect(review.getByText("没有发现清理候选或重号，也没有已排除的章节。")).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "agent_start"))).toHaveLength(0);
  await continueAiSplitCheck(page);
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "agent_start")
    .map(({ args }) => ({
      action: args.request.workspaceContext.action,
      message: args.request.input.messages.at(-1).content,
    })),
  )).toEqual([{ action: "auto", message: "请检查全书分章结构，提出可审阅的修复方案。" }]);
  await expect(page.getByRole("log").getByText("已生成分章候选，等待审阅。")).toBeVisible();
});

test("the draft includes only the source excerpt explicitly quoted", async ({ page }) => {
  await page.goto(projectUrl);
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  const reference = page.locator('[data-slot="composer-reference"]');
  await openRightView(page, "assistant");
  await expect(page.getByText(/下次发送上下文/)).toHaveCount(0);
  await expect(reference).toHaveCount(0);
  const addReference = async () => {
    await page.locator('[data-slot="source-scroll"] [data-source-line]').nth(1).evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.getByRole("button", { name: "引用选中的原文" }).click();
    await expect(input.locator("xpath=ancestor::form").locator(reference)).toBeVisible();
    await expect(input).toBeFocused();
  };
  await addReference();
  await page.getByRole("button", { name: "移除原文引用" }).click();
  await expect(reference).toHaveCount(0);
  await addReference();
  await input.fill("这段是什么意思？");
  await input.press("Enter");
  await expect(reference).toHaveCount(0);
  const request = await page.evaluate(() => window.fixture.calls.find((call) => call.command === "agent_start").args.request);
  expect(request.input.messages.at(-1).content).toContain("阿岚说：“我们走吧。”");
});

test("context breakdown shows capacity only for reported usage", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(`${projectUrl}&locale=en&theme=dark`);
  await openRightView(page, "assistant");
  const trigger = page.getByRole("button", { name: "Context usage", exact: true });
  const usage = page.getByRole("dialog", { name: "Context window" });
  const model = page.getByRole("combobox", { name: "Model for the next request" });
  await model.press("ArrowDown");
  await expect(page.getByRole("option", { selected: true })).toBeVisible();
  const search = page.getByRole("combobox", { name: "Search models", exact: true });
  await expect(search).toBeFocused();
  await search.fill("missing-model");
  await expect(page.getByText("No matching models", { exact: true })).toBeVisible();
  await search.fill("合成");
  await expect(page.getByRole("option", { selected: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(model).toBeFocused();
  await trigger.hover();
  await expect(usage.getByText(/No provider usage report yet/)).toBeVisible();
  await expect(usage.getByRole("meter")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(usage).toBeHidden();
  const input = page.getByRole("textbox", { name: "Project question or additional details" });
  await input.fill("Check the chapter.");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await trigger.press("Enter");
  await expect(usage.getByRole("meter")).toHaveAttribute("aria-valuetext", "150 / 8,192");
  await expect(usage.getByText("Remaining capacity")).toBeVisible();
  await expect(usage.getByText("8,042", { exact: true })).toBeVisible();
  const segments = usage.locator('[data-slot="context-breakdown"] > span');
  expect(await segments.evaluateAll((nodes) => nodes.map((node) => Number.parseFloat(node.style.width)))).toEqual([
    expect.closeTo(100 / 8192 * 100),
    expect.closeTo(50 / 8192 * 100),
  ]);
});

for (const [locale, theme, labels] of [
  ["zh", "light", ["调整右侧面板宽度", "AI 助手与检查器", "下次请求使用的模型", "思考强度", "发送"]],
  ["en", "dark", ["Resize right panel", "AI assistant and inspector", "Model for the next request", "Reasoning effort", "Send"]],
]) {
  test(`assistant toolbar and right panel resize (${locale}, ${theme})`, async ({ page }, testInfo) => {
    const [resize, pane, model, effort, send] = labels;
    await page.setViewportSize({ width: 1240, height: 800 });
    await page.goto(`${projectUrl}&locale=${locale}&theme=${theme}`);
    await openRightView(page, "assistant");
    const panel = page.getByRole("complementary", { name: pane });
    const color = (selector) => page.locator(selector).evaluate((element) => getComputedStyle(element).backgroundColor);
    const chrome = await color('[data-slot="desktop-bar"]');
    expect(await color('[data-slot="project-workspace"]')).toBe(chrome);
    expect(await color('[data-slot="project-workspace"] [data-slot="sidebar"]')).toBe(chrome);
    expect(await color(".aui-thread-root")).toBe(await color('[data-slot="project-workspace-surface"]'));
    const splitter = page.getByRole("separator", { name: resize });
    const controls = [panel.getByRole("combobox", { name: model, exact: true }), ...[effort, send].map((name) => panel.getByRole("button", { name, exact: true }))];
    const checkToolbar = async () => {
      const bounds = await Promise.all(controls.map((button) => button.boundingBox()));
      const rowCenter = (rect) => rect.y + rect.height / 2;
      expect(Math.abs(rowCenter(bounds[0]) - rowCenter(bounds[1]))).toBeLessThan(2);
      expect(Math.abs(rowCenter(bounds[1]) - rowCenter(bounds[2]))).toBeLessThan(2);
      expect(bounds[0].x + bounds[0].width).toBeLessThan(bounds[1].x);
    };
    await checkToolbar();
    const handle = await splitter.boundingBox();
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 96, y, { steps: 6 });
    await page.mouse.up();
    await expect(splitter).toHaveAttribute("aria-valuenow", "416");
    expect((await panel.boundingBox()).width).toBe(416);
    await splitter.press("ArrowRight");
    await expect(splitter).toHaveAttribute("aria-valuenow", "400");
    await page.setViewportSize({ width: 1024, height: 680 });
    await checkToolbar();
    await page.screenshot({ path: testInfo.outputPath("agent-composer.png") });
    await splitter.press("End");
    expect((await panel.boundingBox()).width).toBeLessThanOrEqual(640);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  });
}

for (const [locale, theme, platform] of [
  ["zh", "light", "macos"],
  ["en", "light", "windows"],
  ["zh", "dark", "windows"],
  ["en", "dark", "macos"],
]) {
  test(`1024px assistant chrome, commands and reopening (${locale}, ${theme}, ${platform})`, async ({ page }, testInfo) => {
    const en = locale === "en";
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.goto(`${projectUrl}&locale=${locale}&theme=${theme}&platform=${platform}&longAssistantReply=1`);
    const top = page.locator('[data-slot="desktop-bar"]');
    const rail = top.locator('[data-slot="assistant-header"]');
    const toggle = rightPanelToggle(page);
    const panel = page.getByRole("complementary", { name: en ? "AI assistant and inspector" : "AI 助手与检查器" });
    const input = panel.getByRole("textbox", { name: en ? "Project question or additional details" : "工程问题或补充说明" });
    const send = panel.getByRole("button", { name: en ? "Send" : "发送", exact: true });
    const header = panel.locator("header");
    const tabs = header.getByRole("tablist");
    const assistant = tabs.getByRole("tab", { name: en ? "AI assistant" : "AI 助手", exact: true });
    const inspector = tabs.getByRole("tab", { name: en ? "Clip properties" : "片段属性", exact: true });
    const session = header.getByRole("button", { name: en ? /^Switch conversation:/ : /^切换会话：/ });
    const newSessionLabel = en ? "New conversation" : "新建会话";
    const newSession = page.getByRole("button", { name: newSessionLabel, exact: true });
    const sessionDialog = page.getByRole("dialog", { name: en ? "Switch conversation" : "切换会话" });
    const history = header.getByRole("button", { name: en ? "Analysis versions" : "分析版本历史", exact: true });
    await expect(rail.getByRole("button")).toHaveCount(1);
    await openRightView(page, "inspector");
    await expect(inspector).toHaveAttribute("aria-selected", "true");
    const checkHeader = async (firstAction, lastAction = firstAction) => {
      const [tabBox, firstBox, lastBox, headerBox] = await Promise.all(
        [tabs, firstAction, lastAction, header].map((locator) => locator.boundingBox()),
      );
      expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(firstBox.x);
      expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);
      expect(await header.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(headerBox.width);
    };
    await checkHeader(history, header.getByRole("button", { name: en ? "Characters" : "角色", exact: true }));
    await expect(tabs).toHaveText("");
    const tooltip = page.locator('[data-slot="tooltip-content"][data-open]');
    await inspector.hover();
    await expect(tooltip).toHaveText(en ? "Clip properties" : "片段属性");
    await expect(tooltip).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("right-tab-tooltip-1024.png"), animations: "disabled" });
    await page.mouse.move(0, 0);
    await inspector.press("ArrowLeft");
    await expect(assistant).toBeFocused();
    await expect(tooltip).toHaveText(en ? "AI assistant" : "AI 助手");
    await assistant.press("Enter");
    await expect(assistant).toHaveAttribute("aria-selected", "true");
    await expect(history).toHaveCount(0);
    await checkHeader(session);

    if (platform === "windows") {
      const controls = top.getByRole("group", { name: en ? "Window controls" : "窗口控制" });
      await expect(controls).toBeVisible();
      const toggleBox = await toggle.boundingBox();
      expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual((await controls.boundingBox()).x);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
    await session.click();
    await expect(sessionDialog).toBeVisible();
    await expect(newSession).toBeVisible();
    await expect(sessionDialog.getByRole("option", { name: newSessionLabel, exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(session).toBeFocused();

    // Populate real conversation overflow through the normal composer.
    await input.fill("阅读合成样本");
    await send.click();
    await expect(input).toHaveValue("");
    await expect(panel.getByRole("log").getByText("Reading sample 32", { exact: true })).toBeVisible();

    await input.fill("Keep this draft\n/");
    const tasks = page.getByRole("listbox", { name: en ? "Assistant commands" : "助手命令" });
    await expect(tasks.getByRole("option")).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath("assistant-1024-commands.png"), animations: "disabled" });
    await input.press("Escape");
    await expect(tasks).toBeHidden();
    await expect(input).toHaveValue("Keep this draft\n/");
    await input.fill("Keep this draft\n/split");
    await expect(tasks.getByRole("option")).toHaveCount(1);
    await input.press("Tab");
    await expect(input).not.toBeFocused();
    await expect(tasks).toBeHidden();
    await expect(input).toHaveValue("Keep this draft\n/split");

    const draftPrefix = "Keep this draft\n";
    await input.fill(`${draftPrefix} continued`);
    await input.evaluate((element, cursor) => element.setSelectionRange(cursor, cursor), draftPrefix.length);
    await page.keyboard.insertText("/split");
    await expect(tasks.getByRole("option")).toHaveCount(1);
    await expect(tasks.getByRole("option")).toContainText(en ? "Check chapters" : "检查分章");
    await input.press("Enter");
    await continueAiSplitCheck(page);
    await expect(input).toHaveValue("Keep this draft\n continued");
    await expect.poll(() => page.evaluate(() => window.fixture.calls
      .filter(({ command }) => command === "agent_start")
      .map(({ args }) => args.request.workspaceContext.action),
    )).toEqual(["auto", "auto"]);
    await expect(panel.getByRole("log").getByText("已生成分章候选，等待审阅。")).toBeVisible();

    const viewport = panel.getByRole("log");
    await viewport.evaluate((element) => element.scrollTo({ top: 120, behavior: "instant" }));
    const scroll = () => viewport.evaluate((element) => ({
      top: element.scrollTop,
      remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
    }));
    await expect.poll(async () => (await scroll()).remaining).toBeGreaterThan(100);
    await expect.poll(async () => (await scroll()).top).toBe(120);
    const before = await scroll();
    const column = page.locator(".workspace-pane").filter({ has: page.locator("[data-assistant-composer]") });
    const columnWidth = await column.evaluate((element) => getComputedStyle(element).width);
    const expectDraftAndScroll = async () => {
      await expect(input).toHaveValue("Keep this draft\n continued");
      expect(Math.abs((await scroll()).top - before.top)).toBeLessThanOrEqual(1);
    };

    await inspector.click();
    await expect(inspector).toHaveAttribute("aria-selected", "true");
    await expect(input).toBeHidden();
    await expect(session).toHaveCount(0);
    await checkHeader(history);
    await page.screenshot({ path: testInfo.outputPath("inspector-1024.png"), animations: "disabled" });
    await toggle.click();
    await expect(column).toHaveCSS("width", "0px");
    await toggle.click();
    await expect(column).toHaveCSS("width", columnWidth);
    await expect(inspector).toHaveAttribute("aria-selected", "true");

    await assistant.click();
    await expectDraftAndScroll();
    await toggle.click();
    await expect(column).toHaveCSS("width", "0px");
    await expect(session).toHaveCount(0);
    await toggle.click();
    await expect(column).toHaveCSS("width", columnWidth);
    await expect(assistant).toHaveAttribute("aria-selected", "true");
    await expectDraftAndScroll();

    await session.click();
    await newSession.click();
    await expect(sessionDialog).toBeHidden();
    await expect(input).toHaveValue("");
    await session.click();
    await sessionDialog.getByRole("option").first().click();
    await expect(sessionDialog).toBeHidden();
    await expect(input).toHaveValue("Keep this draft\n continued");
  });
}

test("follow-up routes to a running subagent, clears after send, and preserves a draft when stopped", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto(projectUrl + "&subagentControls=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("并行分析两章");
  await input.press("Enter");
  const activity = page.locator('[data-tool-call-id="child-1"]');
  await expect(activity).toBeVisible();
  const ask = activity.getByRole("button", { name: "追问 第二章分析", exact: true });
  const stop = activity.getByRole("button", { name: "停止 第二章分析", exact: true });
  const recipient = page.locator('[data-slot="composer-recipient"]');
  const askGlyph = await ask.locator("svg").innerHTML();
  await ask.click();
  await expect(ask).toHaveAttribute("aria-pressed", "true");
  expect(await ask.locator("svg").innerHTML()).toBe(askGlyph);
  await expect(input).toBeFocused();
  await expect(recipient).toContainText("第二章分析");
  await input.fill("请复核引号内说话人。");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(recipient).toHaveCount(0);
  await expect(ask).toHaveAttribute("aria-pressed", "false");
  await input.fill("保留这份草稿");
  await ask.click();
  await stop.click();
  await expect(recipient).toHaveCount(0);
  await expect(input).toHaveValue("保留这份草稿");
  await expect(stop).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "agent_control")
    .map(({ args }) => ({ target: args.subagentId, action: args.action })))).toEqual([
    { target: "child-1", action: { kind: "message", text: "请复核引号内说话人。" } },
    { target: "child-1", action: { kind: "stop" } },
  ]);
  await expect(page.getByRole("button", { name: "停止生成" })).toBeEnabled();
});

test("forking a completed reply opens the independent conversation", async ({ page }) => {
  await page.goto(projectUrl);
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("请总结当前章");
  await input.press("Enter");
  await expect(page.getByText("这是解释建议，没有修改已保存分析。")).toBeVisible();
  await page.getByRole("button", { name: "更多", exact: true }).last().click();
  await page.getByRole("menuitem", { name: "从此回复分叉会话" }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "agent_fork")
    .map(({ args }) => args.messageId))).toEqual(["reply-1"]);
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .some(({ command, args }) => command === "agent_history" && args.sessionId === "forked-session"))).toBe(true);
  await page.getByRole("button", { name: "更多", exact: true }).last().click();
  await page.getByRole("menuitem", { name: "从此回复分叉会话" }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "agent_fork")
    .map(({ args }) => args.messageId))).toEqual(["reply-1", "forked-session/reply-1"]);
});

test("a new conversation stays writable after the previous stream reconnects", async ({ page }) => {
  await page.goto(projectUrl + "&subagentControls=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("并行分析两章");
  await input.press("Enter");
  await expect(page.locator('[data-slot="activity-group"]')).toHaveCount(3);

  const historyReads = () => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "agent_history").length);
  const beforeReset = await historyReads();
  await page.evaluate(() => window.fixture.resetAgent());
  await expect.poll(historyReads).toBeGreaterThan(beforeReset);
  await expect(page.locator('[data-slot="activity-group"]')).toHaveCount(3);

  const beforeNew = await historyReads();
  await page.getByRole("button", { name: /^切换会话：/ }).click();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await input.fill("检查当前章");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeEnabled();
  expect(await historyReads()).toBe(beforeNew);
});

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`live reply stays in place across a delayed reconnect (${locale}, ${theme})`, async ({ page }) => {
    const english = locale === "en";
    await page.setViewportSize({ width: english ? 380 : 1280, height: 680 });
    await page.goto(`${projectUrl}&subagentControls=1&longAssistantReply=1&locale=${locale}&theme=${theme}`);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: english ? "Project question or additional details" : "工程问题或补充说明" });
    await input.fill("Check the chapters");
    await input.press("Enter");
    const log = page.getByRole("log");
    const paragraph = log.getByText("Reading sample 1", { exact: true });
    const groups = log.locator('[data-slot="activity-group"]');
    const group = groups.last().locator('[data-slot="activity-trigger"]');
    const liveLabel = log.locator('[data-slot="live-activity-label"]');
    const footer = log.locator('[data-slot="reply-status"]');
    await expect(liveLabel).toHaveCount(1);
    await expect(log.locator('[data-tool-call-id="child-1"] [data-slot="live-activity-label"]')).toContainText("第二章分析");
    await expect(footer).toContainText(english ? "Working" : "工作中");
    const failure = log.locator('[data-tool-call-id="failed-read"]').getByRole("button");
    await expect(group).toContainText(english ? "1 failed step" : "1 步失败");
    await expect(log.locator('[data-slot="assistant-activity"]')).toHaveCount(0);
    await expect(groups).toHaveCount(3);
    expect(await paragraph.evaluate(el => {
      const [first, second] = document.querySelectorAll('[data-slot="activity-group"]');
      const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return follows(first, el) && follows(el, second);
    })).toBe(true);
    await input.fill("Keep this draft");
    await expect(page.getByRole("button", { name: english ? "Send follow-up" : "发送补充", exact: true })).toBeEnabled();
    const later = page.getByRole("button", { name: english ? "Queue for later" : "完成后再做", exact: true });
    await expect(later).toBeEnabled();
    expect(await page.locator("[data-composer-toolbar]").evaluate(node => {
      const buttons = [...node.querySelectorAll("button")].filter(button => button.clientWidth);
      return buttons.every((button, i) => !i || button.getBoundingClientRect().left >= buttons[i - 1].getBoundingClientRect().right - 1);
    })).toBe(true);
    await group.click();
    const longTool = log.locator('[data-tool-call-id="read-17"]');
    await longTool.getByRole("button").press("Enter");
    const toolOutput = longTool.locator('[data-slot="activity-tool-detail"]');
    await toolOutput.evaluate(el => { el.scrollTop = 100; });
    await expect.poll(() => toolOutput.evaluate(el => el.scrollTop)).toBe(100);
    await failure.focus();
    await failure.press("Enter");
    await expect(failure).toHaveAttribute("aria-expanded", "true");
    await expect(failure).toBeFocused();
    if (english) {
      await log.evaluate(el => el.scrollTo({ top: 140, behavior: "instant" }));
      await expect.poll(() => log.evaluate(el => el.scrollTop)).toBe(140);
    } else {
      // Reading a detail at the bottom must also suspend conversation follow.
      await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await toolOutput.evaluate(el => el.focus({ preventScroll: true }));
      await expect(toolOutput).toBeFocused();
    }
    await paragraph.evaluate(el => {
      const root = el.closest('[data-slot="aui_assistant-message-root"]');
      const log = el.closest('[role="log"]');
      const focus = document.activeElement;
      const label = root.querySelector('[data-slot="live-activity-label"]');
      const y = el.getBoundingClientRect().y;
      const scrollTop = log.scrollTop;
      window.replyFrames = [];
      function sample() {
        window.replyFrames.push({
          visible: el.isConnected && root.isConnected && Number(getComputedStyle(root).opacity) === 1,
          focus: document.activeElement === focus,
          current: label?.isConnected && root.querySelectorAll('[data-slot="live-activity-label"]').length === 1 &&
            root.querySelectorAll('[data-slot="reply-status"]').length === 1,
          y: Math.round(el.getBoundingClientRect().y - y),
          scroll: log.scrollTop - scrollTop,
        });
        if (window.samplingReply) requestAnimationFrame(sample);
      }
      window.samplingReply = true;
      window.fixture.holdAgentHistory = true;
      sample();
      window.fixture.resetAgent();
    });
    await page.waitForFunction(() => typeof window.fixture.releaseAgentHistory === "function");
    await expect.poll(() => page.evaluate(() => window.replyFrames.length)).toBeGreaterThan(5);
    await expect(later).toBeVisible();
    await expect(later).toBeDisabled();
    await expect(liveLabel).toHaveCount(1);
    await expect(log.locator('[data-tool-call-id="child-1"] [data-slot="live-activity-label"]')).toContainText("第二章分析");
    await expect(group.locator('[data-slot="live-activity-label"]')).toHaveCount(0);
    const subscriptions = () => page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_subscribe").length);
    const before = await subscriptions();
    await page.evaluate(() => window.fixture.releaseAgentHistory());
    await expect.poll(subscriptions).toBeGreaterThan(before);
    await page.evaluate(() => window.fixture.appendActivityReply("Additional finding"));
    await expect(log.getByText("Additional finding", { exact: true })).toHaveCount(1);
    await expect(liveLabel).toHaveCount(1);
    await expect(footer).toContainText(english ? "Working" : "工作中");
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await expect(failure).toHaveAttribute("aria-expanded", "true");
    await expect(english ? failure : toolOutput).toBeFocused();
    await expect(longTool.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    expect(await toolOutput.evaluate(el => el.scrollTop)).toBe(100);
    await expect(input).toHaveValue("Keep this draft");
    expect(await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      window.samplingReply = false;
      return window.replyFrames.filter(f => !f.visible || !f.focus || !f.current || Math.abs(f.y) > 1 || Math.abs(f.scroll) > 1);
    })).toEqual([]);
    await expect(log.getByText("Reading sample 1", { exact: true })).toHaveCount(1);
  });
}

for (const locale of ["zh", "en"]) {
  test(`local emotion analysis appears as a read-only lookup (${locale})`, async ({ page }) => {
    const en = locale === "en";
    await page.goto(`${projectUrl}&subagentControls=1&locale=${locale}&theme=${en ? "dark" : "light"}`);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: en ? "Project question or additional details" : "工程问题或补充说明" });
    await input.fill("分析本章");
    await input.press("Enter");
    const groups = page.getByRole("log").locator('[data-slot="activity-group"]');
    await expect(groups).toHaveCount(3);
    await page.evaluate(() => window.fixture.startActivityTool("tone", "analyze_emotion", { sha256: "digest", bytes: 23 }));
    const toggle = groups.last().locator('[data-slot="activity-trigger"]');
    await expect(toggle).toContainText(en ? "Analyze passage emotion" : "分析片段情绪");
    await toggle.click();
    await expect(toggle).toContainText(en ? "17 lookups" : "查阅 17 次");
    await page.evaluate(() => window.fixture.finishActivityTool("tone"));
    const step = groups.last().locator('[data-tool-call-id="tone"]');
    await expect(step).toContainText(en ? "Analyze passage emotion" : "分析片段情绪");
    await expect(step).not.toContainText("analyze_emotion");
    await page.evaluate(() => window.fixture.startActivityTool("style", "set_narration_style", { chapter_id: "chapter-0", edits: [{ line: 1, style: "anger" }] }));
    const styleStep = page.getByRole("log").locator('[data-tool-call-id="style"]');
    await expect(styleStep).toContainText(en ? "Adjust narration tone" : "调整朗读语气");
    await page.evaluate(() => window.fixture.finishActivityTool("style"));
    await expect(styleStep).toContainText(en ? "Adjust narration tone" : "调整朗读语气");
    await expect(styleStep).not.toContainText("set_narration_style");
  });
}

test("only the newest working call shimmers through disclosure, completion and reduced motion", async ({ page }) => {
  await page.goto(projectUrl + "&subagentControls=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("核对目录");
  await input.press("Enter");
  const log = page.getByRole("log");
  const live = log.locator('[data-slot="live-activity-label"]');
  const group = log.locator('[data-slot="activity-group"]').last();
  const toggle = group.locator('[data-slot="activity-trigger"]');
  await expect(live).toHaveCount(1);
  await expect(live).toContainText("第二章分析");
  await page.evaluate(() => window.fixture.startActivityTool("pending-context", "read_context", {line: 42}));
  await expect(toggle.locator('[data-slot="live-activity-label"]')).toHaveText("正在读取原文上下文");
  await toggle.click();
  const tool = group.locator('[data-tool-call-id="pending-context"]');
  await expect(tool.locator('[data-slot="live-activity-label"]')).toHaveText("正在读取原文上下文");
  await expect(live).toHaveCount(1);
  await expect(tool).toContainText("第 43 行");
  const animationNames = () => live.evaluate(label => [null, "::before", "::after"].map(pseudo =>
    getComputedStyle(label, pseudo).animationName));
  await expect.poll(animationNames).toContainEqual(expect.stringContaining("tw-shimmer"));
  await expect(log.locator('[class*="animate-spin"]')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(animationNames).toEqual(["none", "none", "none"]);
  await page.evaluate(() => window.fixture.finishActivityTool("pending-context"));
  await expect(live).toHaveCount(1);
  await expect(live).toContainText("第二章分析");
  await page.evaluate(() => window.fixture.startActivityTool("pending-proposal", "finish_splitting", {}));
  await expect(live).toHaveCount(1);
  await expect(live).toHaveText("正在提交分章方案…");
  await expect(group.locator('[data-slot="live-activity-label"]')).toHaveCount(0);
  await page.evaluate(() => window.fixture.finishActivityTool("pending-proposal"));
  await expect(live).toContainText("第二章分析");
  await log.getByRole("button", { name: "停止 第二章分析", exact: true }).click();
  await expect(live).toHaveCount(0);
  await expect(log.locator('[data-slot="reply-status"]')).toContainText("工作中");
});

test("a tool group survives reasoning, follows new calls and yields to the reader", async ({ page }) => {
  await page.goto(projectUrl + "&subagentControls=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("检查章节");
  await input.press("Enter");
  const log = page.getByRole("log");
  const groups = log.locator('[data-slot="activity-group"]');
  await expect(groups).toHaveCount(3);
  const phase = groups.last();
  const trigger = phase.locator('[data-slot="activity-trigger"]');
  await page.evaluate(() => window.fixture.appendActivityStep("先核对标题。"));
  await expect(groups).toHaveCount(3);
  await expect(trigger).toContainText("读取原文片段");
  await trigger.click();
  const scroll = phase.locator('[data-slot="activity-scroll"]');
  await expect(trigger).toContainText("查阅 17 次");
  const remaining = () => scroll.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(remaining).toBeLessThanOrEqual(2);
  await page.evaluate(() => { for (let i = 0; i < 25; i++) window.fixture.appendActivityStep(); });
  await expect(trigger).toContainText("查阅 42 次");
  await expect.poll(remaining).toBeLessThanOrEqual(2);
  await scroll.evaluate(el => { el.scrollTop = 80; });
  await expect(scroll).toHaveAttribute("data-below", "");
  await page.evaluate(() => window.fixture.appendActivityStep("再核对边界。"));
  await expect(groups).toHaveCount(3);
  await expect(trigger).toContainText("查阅 43 次");
  expect(await scroll.evaluate(el => el.scrollTop)).toBe(80);
  await page.evaluate(() => window.fixture.appendActivityReply("目录核对完毕。"));
  await expect(log.getByText("目录核对完毕。")).toBeVisible();
  await trigger.click();
  await expect(trigger).toContainText("查阅 43 次");
  await page.evaluate(() => window.fixture.startActivityTool("unknown-1", "extra_work", {}));
  await expect(log.locator('[data-tool-call-id="unknown-1"]')).toBeVisible();
  await expect(groups).toHaveCount(4);
});

for (const ready of [false, true]) {
  test(`empty assistant puts the chapter's next action first (analysis ready: ${ready})`, async ({ page }) => {
    await page.goto(projectUrl + (ready ? "&groupSpeech=1" : ""));
    await openRightView(page, "assistant");
    const buttons = page.locator('[data-slot="chapter-suggestions"]').getByRole("button");
    await expect(buttons.first()).toHaveText(ready ? "收听本章多角色版" : "分析本章角色");
    await expect(buttons.last()).toHaveText("检查分章");
  });
}

for (const [locale, theme] of [["zh", "light"], ["zh", "dark"], ["en", "light"], ["en", "dark"]]) {
  test(`activity list and recipient fit a 380px window (${locale}, ${theme})`, async ({ page }) => {
    const english = locale === "en";
    await page.setViewportSize({ width: 380, height: 600 });
    await page.goto(`${projectUrl}&subagentControls=1&compactActivityReply=1&locale=${locale}&theme=${theme}`);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: english ? "Project question or additional details" : "工程问题或补充说明" });
    await input.fill("Analyze two chapters independently");
    await input.press("Enter");
    const heading = page.getByRole("heading", { level: 2, name: "阅读摘要" });
    await expect(heading).toHaveCSS("font-size", "16px");
    const table = page.locator(".aui-md-table-wrapper");
    await expect.poll(() => table.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    const groups = page.locator('[data-slot="activity-group"]');
    await expect(groups).toHaveCount(3);
    const activity = groups.last();
    const earlier = groups.first();
    const trigger = activity.locator('[data-slot="activity-trigger"]');
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.focus();
    await trigger.press("Enter");
    await expect(trigger).toBeFocused();
    const list = activity.locator('[data-slot="activity-list"]');
    await expect(list.locator(':scope > li')).toHaveCount(17);
    expect(await list.evaluate(el => ({
      maxHeight: getComputedStyle(el).maxHeight,
      fits: el.lastElementChild.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1,
    }))).toEqual({ maxHeight: "none", fits: true });
    await earlier.locator('[data-slot="activity-trigger"]').click();
    const first = earlier.getByRole("button", { name: english ? "Reasoning" : "思考", exact: true });
    await first.click();
    await expect(earlier.getByText("先检查原文。")).toBeVisible();
    const taskRow = page.locator('[data-tool-call-id="child-1"]');
    await expect(taskRow.locator('[data-slot="activity-row-elapsed"]')).toHaveText(/s$/);
    const child = taskRow.getByRole("button", { name: english ? "View subagent: 第二章分析" : "查看子任务：第二章分析" });
    await child.click();
    await expect(page.getByRole("log").getByText("正在阅读第二章。")).toBeVisible();
    await page.getByRole("button", { name: english ? "Go back" : "返回上一级" }).click();
    await expect(child).toBeFocused();
    await expect(first).toHaveAttribute("aria-expanded", "true");
    const ask = taskRow.getByRole("button", { name: english ? "Ask 第二章分析" : "追问 第二章分析", exact: true });
    await ask.click();
    const chip = page.locator('[data-slot="composer-recipient"]');
    await expect(chip).toBeVisible();
    expect((await chip.boundingBox()).x + (await chip.boundingBox()).width).toBeLessThanOrEqual(380);
    await chip.getByRole("button", { name: english ? "Remove follow-up recipient" : "移除追问目标" }).click();
    await expect(input).toBeFocused();
    await expect(chip).toHaveCount(0);
    const failure = activity.locator('[data-tool-call-id="failed-read"]').getByRole("button");
    const log = page.getByRole("log");
    const longTool = activity.locator('[data-tool-call-id="read-17"]');
    const longToggle = longTool.getByRole("button");
    const logTop = () => log.evaluate(el => el.scrollTop);
    const groupScroll = activity.locator('[data-slot="activity-scroll"]');
    await groupScroll.evaluate(el => { el.scrollIntoView({ block: "center" }); el.scrollTop = 0; });
    await expect(groupScroll).toHaveAttribute("data-below", "");
    const pointInGroup = await groupScroll.evaluate(el => {
      const box = el.getBoundingClientRect();
      const footer = el.closest('[role="log"]').querySelector(".aui-thread-viewport-footer").getBoundingClientRect();
      const top = Math.max(box.top, el.closest('[role="log"]').getBoundingClientRect().top);
      const x = box.left + box.width / 2;
      const y = (top + Math.min(box.bottom, footer.top)) / 2;
      return { x, y, inside: el.contains(document.elementFromPoint(x, y)) };
    });
    expect(pointInGroup.inside).toBe(true);
    await page.mouse.move(pointInGroup.x, pointInGroup.y);
    await page.mouse.wheel(0, 850);
    await expect.poll(() => groupScroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await expect(failure).toBeInViewport();
    await longToggle.focus();
    await longToggle.press("Tab");
    await expect(failure).toBeFocused();
    await failure.press("Enter");
    await expect(failure).toHaveAttribute("aria-expanded", "true");
    await expect(activity.getByText("PRIVATE_PROVIDER_RESPONSE")).toHaveCount(0);
    await longToggle.click();
    await expect(first).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("log", { name: english ? "Subagent conversation" : "子任务会话" })).toHaveCount(0);
    await expect(failure).toHaveAttribute("aria-expanded", "true");
    const detail = longTool.locator('[data-slot="activity-tool-detail"]');
    await expect(detail).toContainText("Excerpt 60");
    await detail.evaluate(el => el.scrollIntoView({ block: "center" }));
    await detail.focus();
    await expect.poll(() => detail.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    const beforeDetail = await logTop();
    await detail.press("End");
    await expect.poll(() => detail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(2);
    expect(Math.abs(await logTop() - beforeDetail)).toBeLessThanOrEqual(1);
    // Target the visible output without automation scrolling the conversation
    // to center a detail that is partially covered by the sticky composer.
    const point = await detail.evaluate(el => {
      const box = el.getBoundingClientRect();
      const footer = document.querySelector(".aui-thread-viewport-footer").getBoundingClientRect();
      const group = el.closest('[data-slot="activity-scroll"]').getBoundingClientRect();
      const top = Math.max(box.top, group.top, el.closest('[role="log"]').getBoundingClientRect().top);
      const x = box.left + box.width / 2;
      const y = (top + Math.min(box.bottom, group.bottom, footer.top)) / 2;
      return { x, y, inside: el.contains(document.elementFromPoint(x, y)) };
    });
    expect(point.inside).toBe(true);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -120);
    await expect.poll(() => detail.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(40);
    expect(Math.abs(await logTop() - beforeDetail)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(380);
  });
}

test("parallel subagents have distinct live transcripts, a shared directory and scoped controls", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto(projectUrl + "&subagentControls=1&parallelChildren=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("并行核对");
  await input.press("Enter");
  const directory = page.getByRole("button", { name: "子任务目录" });
  await expect(directory).toContainText("活跃中");
  await expect(directory).toContainText("3");
  await input.fill("这段补充先留在主会话");
  const popover = page.getByRole("dialog", { name: "子任务目录" });
  const second = popover.getByRole("button", {name:"查看子任务：第二章分析"});
  const transcript = page.getByRole("log", {name:"子任务会话"});
  const nested = transcript.getByRole("button", {name:"查看子任务：核对引语"});
  const back = page.getByRole("button", {name:"返回上一级"});
  await directory.click();
  await expect(popover.getByRole("heading", {name:"运行中"})).toBeVisible();
  await second.click();
  await expect(input).toBeHidden();
  await expect(transcript).toContainText("正在阅读第二章。");
  await expect(transcript).not.toContainText("第三章有两名说话人。");
  await nested.click();
  await expect(transcript).toContainText("引语出现在第二段。");
  await page.evaluate(() => window.fixture.appendChildText("nested-child", "核对结束。"));
  await expect(transcript).toContainText("核对结束。");
  await back.press("Escape");
  await expect(nested).toBeFocused();
  await back.click();
  await expect(directory).toBeFocused();
  await expect(input).toHaveValue("这段补充先留在主会话");
  await directory.click();
  await popover.getByRole("button", {name:"追问 核对引语",exact:true}).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("这段补充先留在主会话");
  await expect(page.locator('[data-slot="composer-recipient"]')).toContainText("核对引语");
  await input.fill("请检查第二段");
  await input.press("Enter");
  await expect(page.locator('[data-slot="composer-recipient"]')).toHaveCount(0);
  await directory.click();
  const stop = popover.getByRole("button", {name:"停止 第三章分析",exact:true});
  await page.evaluate(() => { window.fixture.rejectChildStopOnce = true; });
  await stop.click();
  await expect(popover.getByRole("alert").filter({hasText:"未能停止子任务"})).toBeVisible();
  await stop.click();
  await expect(stop).toHaveCount(0);
  await expect(popover.getByRole("button", {name:"停止 核对引语",exact:true})).toBeEnabled();
  await expect(popover.getByRole("heading", {name:"已结束"})).toBeVisible();
  await popover.getByRole("button", {name:"查看子任务：第三章分析"}).click();
  await expect(transcript).toContainText("第三章有两名说话人。");
  await expect(page.locator("[data-current-subagent-pane] header")).toContainText("已停止");
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_start").length)).toBe(1);
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_control").map(c => [c.args.action.kind, c.args.subagentId]))).toEqual([["message","nested-child"],["stop","child-2"],["stop","child-2"]]);
});

test("subagent reader stays mounted through reconnect and remains accessible after completion", async ({ page }) => {
  await page.goto(projectUrl + "&subagentControls=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("检查章节");
  await input.press("Enter");
  const directory = page.getByRole("button", { name: "子任务目录" });
  await expect(directory).toBeVisible();
  await input.fill("等看完再发");
  await page.evaluate(() => window.fixture.appendChildText("child-1", Array.from({length:60}, (_,i) => "记录 "+i).join("\n\n")));
  await directory.click();
  const popover = page.getByRole("dialog", { name: "子任务目录" });
  const child = popover.getByRole("button", { name: "查看子任务：第二章分析" });
  await child.click();
  const reader = page.getByRole("log", {name:"子任务会话"});
  await expect(reader.getByText("记录 59", { exact:true })).toBeVisible();
  await reader.evaluate(el => { el.scrollTop = 120; });
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(120);
  await reader.evaluate(viewport => {
    const text = [...viewport.querySelectorAll("p")].find(p => p.textContent === "记录 2");
    const y = text.getBoundingClientRect().y;
    window.childFrames = [];
    function sample() {
      window.childFrames.push(text.isConnected && text.checkVisibility() && Math.abs(text.getBoundingClientRect().y-y)<=1 && Math.abs(viewport.scrollTop-120)<=1);
      if (window.sampleChild) requestAnimationFrame(sample);
    }
    window.sampleChild = true;
    sample();
    window.fixture.holdAgentHistory = true;
    window.fixture.resetAgent();
  });
  await page.waitForFunction(() => typeof window.fixture.releaseAgentHistory === "function" && window.childFrames.length >= 8);
  const subs = () => page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_subscribe").length);
  const before = await subs();
  await page.evaluate(() => window.fixture.releaseAgentHistory());
  await expect.poll(subs).toBeGreaterThan(before);
  await page.evaluate(() => window.fixture.appendChildText("child-1","新的检查结果"));
  await expect(reader).toContainText("新的检查结果");
  await page.evaluate(() => window.fixture.settleActivity());
  await expect(page.locator("[data-current-subagent-pane] header")).toContainText("已完成");
  const frames = await page.evaluate(() => { window.sampleChild = false; return window.childFrames; });
  expect(frames).not.toContain(false);
  const back = page.getByRole("button", {name:"返回上一级"});
  await back.click();
  await expect(directory).toBeFocused();
  await directory.click();
  await expect(popover.getByRole("heading", {name:"已结束"})).toBeVisible();
  await child.click();
  await expect(reader).toContainText("新的检查结果");
  await back.click();
  await expect(input).toHaveValue("等看完再发");
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_start").length)).toBe(1);
});

test("a closed run with a stale child receipt stays inspectable as finished", async ({page}) => {
  await page.goto(projectUrl + "&subagentControls=1&staleChildState=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", {name:"工程问题或补充说明"});
  await input.fill("检查章节");
  await input.press("Enter");
  const directory = page.getByRole("button", { name: "子任务目录" });
  await expect(directory).toContainText("活跃中");
  await page.evaluate(() => window.fixture.settleActivity());
  await expect(directory).toContainText("已结束");
  await directory.click();
  const popover = page.getByRole("dialog", { name: "子任务目录" });
  await expect(popover.getByRole("heading", {name:"已结束"})).toBeVisible();
  await expect(popover.getByRole("button",{name:"停止 第二章分析",exact:true})).toHaveCount(0);
  await popover.getByRole("button",{name:"查看子任务：第二章分析"}).click();
  await expect(page.locator("[data-current-subagent-pane] header")).toContainText("已结束");
  await expect(page.getByRole("log")).toContainText("正在阅读第二章。");
});

test("subagent directory loads an older transcript without starting work", async ({page}) => {
  await page.goto(projectUrl + "&subagentControls=1&olderChild=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", {name:"工程问题或补充说明"});
  await input.fill("查看委派");
  await input.press("Enter");
  await page.getByRole("button", {name:"子任务目录"}).click();
  const popover = page.getByRole("dialog", { name: "子任务目录" });
  const older = popover.getByRole("button", {name:"加载更早的消息"});
  await page.evaluate(() => { window.fixture.failAgentHistory = true; });
  await older.click();
  await expect(popover.getByRole("alert").filter({hasText:"会话读取未完成"})).toBeVisible();
  await page.evaluate(() => { window.fixture.failAgentHistory = false; });
  await older.click();
  const old = popover.getByRole("button", {name:"查看子任务：归档分析"});
  await expect(old).toBeFocused();
  await old.click();
  await expect(page.getByRole("log")).toContainText("归档的检查结果。");
  await expect(page.getByRole("button",{name:"停止 归档分析",exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"返回上一级"}).click();
  await expect(page.getByRole("button", { name: "子任务目录" })).toBeFocused();
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "agent_start").length)).toBe(1);
});

test("assistant distinguishes a failed connection read from an empty account, and retries without sending", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&holdLlmSnapshot=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  const setup = page.getByRole("button", { name: "配置助手模型" });
  await expect(page.getByText("正在读取模型…", { exact: true })).toBeVisible();
  await expect(setup).toHaveCount(0);
  await input.fill("保留我的问题");
  await page.evaluate(() => window.fixture.finishLlmRead(true));
  await expect(page.getByText("未能读取助手模型。")).toBeVisible();
  await expect(setup).toHaveCount(0);
  await page.getByRole("button", { name: "重新读取模型" }).press("Enter");
  await expect(page.getByText("正在读取模型…", { exact: true })).toBeVisible();
  await page.evaluate(() => window.fixture.finishLlmRead(false));
  await expect(setup).toBeVisible();
  await expect(input).toHaveValue("保留我的问题");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.fixture.unexpected)).toEqual([]);
});

test("switching assistant and properties never divides the pane, even before the exit frame", async ({ page }) => {
  await page.goto(projectUrl);
  await openRightView(page, "assistant");
  const draft = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await draft.fill("还没发出去");
  const hosts = page.locator(".workspace-pane [role=tabpanel]").filter({ hasNot: page.locator("[role=tabpanel]") });
  // An outgoing, still-mounted panel must stop occupying space immediately.
  await openRightView(page, "inspector");
  await openRightView(page, "assistant");
  await expect(draft).toHaveValue("还没发出去");
  const underline = await page.getByRole("tab", { name: "AI 助手", exact: true }).evaluate((tab) => {
    const style = getComputedStyle(tab, "::after");
    return [style.opacity, style.transitionDuration];
  });
  expect(underline).toEqual(["1", "0s"]);
  const visible = await hosts.evaluateAll((nodes) => {
    const leaving = nodes.find((node) => node.inert);
    if (!leaving) throw new Error("Expected a mounted inactive panel");
    const wasHidden = leaving.hidden;
    leaving.hidden = false;
    leaving.setAttribute("data-ending-style", "");
    const sizes = nodes.map((node) => node.offsetHeight);
    leaving.hidden = wasHidden;
    leaving.removeAttribute("data-ending-style");
    return sizes.filter(Boolean);
  });
  expect(visible).toHaveLength(1);
  expect(visible[0]).toBeGreaterThan(350);
});

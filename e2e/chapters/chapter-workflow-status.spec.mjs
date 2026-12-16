import { chapterTask, openRightView, rightPanelToggle } from "../chapter-task.mjs";
import { expect, test } from "@playwright/test";

const workspace = "/project/fixture-project?fixture=desktop&analysis=1&audio=1";

test("a finished analysis from another chapter leaves the current chapter ready to listen", async ({ page }) => {
  await page.goto(workspace + "&agentScenario=analysis-result&holdListening=1");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", {kind:"mode", value:"multi_role"}));
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("查看上一章的分析结果");
  await input.press("Enter");
  await expect(page.locator("[data-analysis-review-card]")).toBeVisible();
  await expect(bar.getByRole("button", { name: "返回原任务" })).toHaveCount(0);
  await bar.getByRole("button", { name: "分析角色并播放" }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "listening_batch_start")
    .map(({ args }) => args.request.firstChapterId))).toEqual(["chapter-1"]);
});

test("a completed background recording leaves no recovery action", async ({ page }) => {
  await page.goto(workspace);
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await (await chapterTask(page, "分析本章角色")).click();
  await bar.getByRole("button", { name: "自动配音并播放" }).click();
  await expect(bar.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  const view = bar.getByRole("button", { name:"查看", exact:true });
  await expect(view).toBeVisible();
  await page.evaluate(() => {
    const { run } = window.fixture.audio;
    Object.assign(run, { status:"succeeded", currentIndex:null, completedUnits:run.unitCount, revision:run.revision+1 });
  });
  await expect(view).toBeHidden();
  await expect(bar.getByRole("button", { name:"返回原任务" })).toHaveCount(0);
});

test("strict attribution checks do not prevent resuming a recording with narrator fallback", async ({ page }) => {
  await page.goto(workspace);
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await (await chapterTask(page, "分析本章角色")).click();
  await bar.getByRole("button", { name: "自动配音并播放" }).click();
  await expect(bar.getByRole("button", { name: "停止生成" })).toBeVisible();
  const runId = await page.evaluate(() => {
    window.fixture.generationBlockers = [{
      kind: "unknown_attribution", count: 2, line: 1, range: null,
      characterId: null, characterName: null, segmentId: null, detail: null,
    }];
    const { run } = window.fixture.audio;
    Object.assign(run, { status: "cancelled", currentIndex: null, revision: run.revision + 1 });
    return run.id;
  });
  const resume = bar.getByRole("button", { name: "继续生成", exact: true });
  await expect(resume).toBeEnabled();
  await bar.getByRole("button", { name: "生成前检查", exact: true }).click();
  await expect(page.getByText("2 处归属未知", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await resume.click();
  await expect(bar.getByRole("button", { name: "停止生成" })).toBeVisible();
  const requests = await page.evaluate(() => window.fixture.calls
    .filter(c => c.command === "chapter_audio_start").map(c => c.args.request));
  expect(requests).toEqual([{ kind: "resume", run_id: runId }]);
});

test("a committed cast replaces old warnings before the first audio run", async ({ page }) => {
  await page.goto(workspace + "&holdListening=1");
  await (await chapterTask(page, "分析本章角色")).click();
  const bar = page.getByRole("region", { name: "章节播放控制" });
  const generate = await chapterTask(page, "生成本章音频");
  await page.evaluate(() => {
    window.fixture.generationBlockers = [
      { kind:"missing_binding", count:1, line:1, characterId:"character-a", characterName:"阿岚" },
      { kind:"unknown_attribution", count:6, line:1 },
    ];
    window.fixture.dropListeningReceipt = true;
  });
  const check = page.getByRole("dialog", { name: "生成前检查" });
  const inspect = bar.getByRole("button", { name:"生成前检查", exact:true });
  await inspect.click();
  await expect(check.getByRole("heading",{name:/缺少音色/})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  await generate.click();
  await page.evaluate(() => window.fixture.checkpointListening("casting"));
  await expect(bar).toContainText("正在分配音色");
  await expect(generate).toHaveCount(0);
  await expect(bar).not.toContainText(/生成条件待处理|缺少音色|0\/1/);
  await page.evaluate(() => window.fixture.checkpointListening("waiting_for_audio"));
  await expect(bar).toContainText("等待生成音频");
  await page.evaluate(() => window.fixture.checkpointListening("failed","voice_required"));
  await expect(bar.getByRole("button", { name: "重试收听" })).toBeEnabled();
  await expect(bar.getByRole("button", { name: "查看模型中心" })).toBeEnabled();
  await inspect.click();
  await expect(check.getByRole("heading",{name:/待确认归属\s*6/})).toBeVisible();
  await expect(check.getByText("6 处归属未知")).toBeVisible();
  await expect(check).not.toContainText("项生成问题");
  await expect(check.getByRole("heading",{name:/缺少音色/})).toHaveCount(0);
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "listening_batch_start"))).toHaveLength(1);
});

test("chapter workflow prioritizes attribution and binding, then returns to active generation", async ({ page }) => {
  await page.goto(workspace);
  const status = page.getByRole("region", { name: "章节播放控制" });
  const start = Buffer.byteLength("第1章 山雨\r\n");
  const end = start + Buffer.byteLength("阿岚说：“我们走吧。”\n");
  await page.evaluate(({ start, end }) => {
    const blocker = { count: 1, line: 1, range: { start, end }, segmentId: null, detail: null };
    window.fixture.generationBlockers = [
      { ...blocker, kind: "missing_binding", characterId: "character-a", characterName: "阿岚" },
      { ...blocker, kind: "unknown_attribution", characterId: null, characterName: null },
    ];
  }, { start, end });
  await status.getByRole("button", { name: "本书音频设置", exact: true }).click();
  await page.getByRole("radio", {name:"多角色", exact:true}).check();
  await page.keyboard.press("Escape");
  await (await chapterTask(page, "分析本章角色")).click();
  await expect(page.locator('[data-slot="workspace-notices"]')).toHaveCount(0);
  await expect(page.getByText("需要可用的角色归属", { exact: true })).toHaveCount(0);
  await expect(status.getByRole("button", { name: "生成本章音频", exact: true })).toBeHidden();

  await expect(status.getByRole("button", { name: "自动配音并播放", exact: true })).toBeEnabled();
  await expect(status).not.toContainText("生成条件待处理");
  await status.getByRole("button", { name: "生成前检查", exact: true }).click();
  const check = page.getByRole("dialog", { name: "生成前检查" });
  await check.getByRole("button", { name: "定位并修正" }).click();
  await expect(check).toBeHidden();
  await expect(page.getByRole("tab", { name: "片段属性", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(offset => window.fixture.calls.some(({ command, args }) =>
    command === "chapter_analysis_excerpt" && args.chapterId === "chapter-0" && args.range.start === offset
  ), start)).toBe(true);

  await page.evaluate(() => {
    window.fixture.generationBlockers = window.fixture.generationBlockers.filter(({ kind }) => kind === "missing_binding");
  });
  await page.getByLabel("说话人", { exact: true }).selectOption("character-a");
  await expect(page.getByRole("status").filter({ hasText: /^已保存$/ })).toBeVisible();
  await status.getByRole("button", { name: "生成前检查", exact: true }).click();
  const repair = check.getByRole("button", { name: "为「阿岚」选择音色" });
  await repair.focus();
  await repair.press("Enter");
  const voices = check.getByRole("region", { name: "本章声音设置", exact: true });
  const voiceSearch = page.getByRole("combobox", { name: "搜索音色" });
  await expect(voiceSearch).toBeFocused();
  await voiceSearch.fill("Heart");
  await page.getByRole("option", { name: /选择音色「Heart」/ }).click();
  await page.evaluate(() => { window.fixture.generationBlockers = []; });
  await voices.getByRole("button", { name: /将「Heart」绑定给/ }).click();

  await expect(check.getByText("生成条件已满足。")).toBeVisible();
  await page.keyboard.press("Escape");
  await status.getByRole("button", { name: "自动配音并播放", exact: true }).click();
  await expect(status.getByRole("button",{name:"停止生成",exact:true})).toBeVisible();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await status.getByRole("button", { name: "查看", exact: true }).click();
  await expect(status.getByRole("button",{name:"停止生成",exact:true})).toBeVisible();
  await expect(status.getByRole("button", { name: "查看", exact: true })).toBeHidden();

  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await expect(status.getByRole("button", { name: "查看", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const { run } = window.fixture.audio;
    Object.assign(run, { status: "cancelled", currentIndex: null, revision: run.revision + 1 });
  });
  await expect(status.getByRole("button", { name: "返回原任务" })).toHaveAttribute("title", /山雨/);
  await status.getByRole("button", { name: "返回原任务" }).click();
  await expect(status.getByRole("button", { name: "继续生成", exact: true })).toBeVisible();

  const calls = await page.evaluate(() => window.fixture.calls);
  const analysis = calls.filter(({ command }) => command === "agent_start");
  const generation = calls.filter(({ command }) => command === "listening_batch_start");
  expect(analysis).toHaveLength(1);
  expect(analysis[0].args.request.workspaceContext).toMatchObject({ action: "analyze", chapterId: "chapter-0" });
  expect(generation).toHaveLength(1);
  expect(generation[0].args.request).toMatchObject({ firstChapterId: "chapter-0", target: { kind: "multi_role_chapter" } });
});

test("returning to assistant analysis opens the original task in a narrow workspace", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 680 });
  await page.goto(workspace + "&agentScenario=running&locale=en&theme=dark");
  const status = page.getByRole("region", { name: "Chapter playback controls" });
  await (await chapterTask(page, "Analyze chapter characters")).click();
  await expect(status.getByRole("button", { name: "View assistant task" })).toBeVisible();
  const toggle = rightPanelToggle(page);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(status.getByRole("button", { name: "View assistant task" })).toBeVisible();

  await page.getByRole("button", { name: "Next chapter", exact: true }).click();
  await expect(status.getByRole("button", { name: "Return to task" })).toHaveAttribute("title", /第1章 山雨/);
  await status.getByRole("button", { name: "Return to task" }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("complementary", { name: "AI assistant and inspector" })).toBeFocused();
  await expect(status.getByRole("button", { name: "View assistant task" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(900);
  expect(await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "agent_start"))).toHaveLength(1);
});

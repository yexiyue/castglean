import { chapterTask, rightPanelToggle } from "../chapter-task.mjs";
import { expect, test } from "@playwright/test";

const workspace = "/project/fixture-project?fixture=desktop&analysis=1&audio=1";

test("a host blocker discovered during generation returns focus to the lone check entry", async ({ page }) => {
  await page.goto(workspace);
  await (await chapterTask(page, "分析本章角色")).click();
  const bar = page.getByRole("region", { name: "章节播放控制" });
  const generate = await chapterTask(page, "生成本章音频");
  await expect(generate).toBeEnabled();
  await page.evaluate(() => { window.fixture.missingVoice = true; });
  await generate.click();
  const check = page.getByRole("dialog", { name: "生成前检查" });
  await expect(check).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(check).toBeHidden();
  // 阻塞摘要在左区只读显示，右区的「生成前检查」是唯一的检查入口，焦点回到它。
  await expect(bar.getByText("1 个配音对象缺少音色", { exact: true })).toBeVisible();
  const notice = bar.getByRole("button", { name: "生成前检查", exact: true });
  await expect(notice).toBeFocused();
  await notice.press("Enter");
  await expect(check).toBeVisible();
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

  await expect(status.getByText("2 项生成条件待处理", { exact: true })).toBeVisible();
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
  await status.getByRole("button", { name: "生成本章音频", exact: true }).click();
  await expect(status.getByRole("progressbar")).toBeVisible();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await status.getByRole("button", { name: "查看", exact: true }).click();
  await expect(status.getByRole("progressbar")).toBeVisible();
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
  const generation = calls.filter(({ command }) => command === "chapter_audio_start");
  expect(analysis).toHaveLength(1);
  expect(analysis[0].args.request.workspaceContext).toMatchObject({ action: "analyze", chapterId: "chapter-0" });
  expect(generation).toHaveLength(1);
  expect(generation[0].args).toMatchObject({ chapterId: "chapter-0", input: { mode: "multi_role" } });
});

test("returning to assistant listening opens the original task in a narrow workspace", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 680 });
  await page.goto(workspace + "&agentScenario=running&locale=en&theme=dark");
  const status = page.getByRole("region", { name: "Chapter playback controls" });
  await status.getByRole("button", { name: "Book audio settings" }).click();
  await page.getByRole("radio", {name:"Multiple characters"}).check();
  await page.getByRole("dialog", { name: "Book audio settings" }).getByRole("button", { name: "Listen with character voices" }).click();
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

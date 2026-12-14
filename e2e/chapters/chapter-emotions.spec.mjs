import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

const fixture = "/project/fixture-project?fixture=desktop&analysis=1&no-default=1";
const input = page => page.getByRole("textbox", {name: /工程问题或补充说明|Project question or additional details/});
const calls = (page, name) => page.evaluate(command => window.fixture.calls.filter(c => c.command === command).map(c => c.args.target), name);

async function selectText(locator, text) {
  await locator.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.data.indexOf(text);
      if (start >= 0) {
        getSelection().setBaseAndExtent(node, start, node, start + text.length);
        return;
      }
    }
    throw new Error("fixture selection not found");
  }, text);
}

async function runCommand(page, draft = "") {
  await openRightView(page, "assistant");
  await input(page).fill(draft + "/emotion");
  const menu = page.getByRole("listbox", { name: /助手命令|Assistant commands/ });
  await expect(menu.getByRole("option")).toHaveText(/^(分析本章情绪|Analyze chapter emotions)\/emotion$/);
  await input(page).press("Enter");
  await expect(input(page)).toHaveValue(draft);
}

for (const en of [false, true]) {
  test(`local emotions from the reader and /emotion, no chat model (${en ? "en" : "zh"})`, async ({ page }, testInfo) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({width: en ? 1024 : 1360, height: 680});
    await page.goto(fixture + "&groupSpeech=1&emotionModel=ready" + (en ? "&locale=en&theme=dark" : "&theme=light"));
    const segment = page.locator("[data-segment-id]").nth(1);
    await segment.hover();
    const toolbar = page.locator('[data-source-actions="segment"]');
    const action = toolbar.getByRole("button", {name: en ? "Analyze emotion" : "分析情绪"});
    await expect(action).toBeVisible();
    expect(await calls(page,"analyze_emotions")).toEqual([]);
    await action.click();
    const inspector = page.getByRole("region", {name: en ? "Passage emotion" : "片段情绪"});
    const joy = en ? "Joy, Excitement" : "喜悦、兴奋";
    await expect(inspector).toContainText(joy);
    await expect(inspector).toContainText(en ? "Positive" : "积极");
    const [target] = await calls(page, "analyze_emotions");
    expect(target).toMatchObject({source:{chapterId:"chapter-0",sha256:"a".repeat(64)},revision:1,scope:{kind:"passage",range:{start:expect.any(Number),end:expect.any(Number)}}});
    expect(Object.keys(target).sort()).toEqual(["revision","scope","source"]);
    await page.mouse.move(0,0);
    await segment.hover();
    await expect(toolbar).toContainText(joy);
    await expect(toolbar).toBeInViewport({ratio:1});
    await page.screenshot({path:testInfo.outputPath("reader.png"),animations:"disabled"});
    await page.keyboard.press("Escape");
    await runCommand(page, "Keep this draft\n");
    const results = page.getByRole("region", {name: en ? "Chapter emotions" : "本章情绪"});
    await expect(results).toContainText(en ? "No clear emotion" : "情绪不明确");
    await expect(results).toContainText(en ? "Neutral" : "中性");
    await expect(results).toBeInViewport({ratio:1});
    await page.screenshot({path:testInfo.outputPath("assistant.png"),animations:"disabled"});
    await results.getByRole("button", {name:en ? "Next page" : "下一页"}).click();
    await expect(results).toContainText("6–7");
    await results.getByRole("button").filter({hasText:joy}).first().click();
    await expect(inspector).toContainText(joy);
    expect((await calls(page,"analyze_emotions"))[1].scope).toEqual({kind:"chapter"});
    expect(await calls(page,"agent_start")).toEqual([]);
    expect(await page.evaluate(() => window.fixture.unexpected)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("unattributed text, stop and late completion cannot overwrite the new chapter", async ({ page }) => {
  await page.goto(fixture + "&emotionModel=ready");
  await page.evaluate(() => { window.fixture.delayEmotion = true; });
  await runCommand(page);
  const results = page.getByRole("region", {name:"本章情绪"});
  await expect(results).toContainText("0 / 4");
  await results.getByRole("button", {name:"停止"}).click();
  await expect(results).toContainText("正在停止");
  await expect.poll(async () => (await calls(page,"cancel_emotion_analysis")).length).toBe(1);
  await page.evaluate(() => window.fixture.releaseEmotion());
  await expect(results).toBeHidden();
  await runCommand(page);
  await results.getByRole("button").filter({hasText:"喜悦"}).first().click();
  await expect(page.getByRole("region", {name:"片段情绪"})).toContainText("喜悦");
  await page.getByRole("treeitem", {name:/第2章 山雨/}).click();
  await page.evaluate(() => { window.fixture.delayEmotion = true; });
  await runCommand(page);
  await expect(results).toContainText("0 / 4");
  await page.getByRole("treeitem", {name:/第1章 山雨/}).click();
  await expect(results).toBeHidden();
  await page.evaluate(() => window.fixture.releaseEmotion());
  await expect.poll(async () => (await calls(page,"cancel_emotion_analysis")).length).toBe(2);
  await expect(results).toBeHidden();
  expect(await calls(page,"agent_start")).toEqual([]);
});

test("missing classifier links to Model Center without starting jobs", async ({ page }) => {
  await page.goto(fixture + "&emotionModel=missing");
  await runCommand(page);
  const results = page.getByRole("region", {name:"本章情绪"});
  await expect(results).toContainText("Liudev RoBERTa");
  await expect(results.getByRole("link", {name:"去模型中心"})).toHaveAttribute("href", /models.*emotion/);
  await results.getByRole("button", {name:"关闭情绪结果"}).click();
  await expect(results).toBeHidden();
  expect(await calls(page,"prepare_model")).toEqual([]);
  expect(await calls(page,"agent_start")).toEqual([]);
});

test("unannotated selection uses exact source bytes, with repeat analysis in the inspector", async ({page}) => {
  await page.setViewportSize({width:1024,height:680});
  await page.goto(fixture + "&emotionModel=ready");
  await selectText(page.locator('[data-source-line="1"]'), "我们走吧。");
  const selection = page.locator('[data-source-actions="selection"]');
  await selection.getByRole("button",{name:"分析情绪"}).click();
  const region = page.getByRole("region",{name:"片段情绪"});
  await expect(region).toContainText("喜悦");
  await region.getByRole("button",{name:"重新分析情绪"}).click();
  await expect.poll(async () => (await calls(page,"analyze_emotions")).length).toBe(2);
  const [first,second] = await calls(page,"analyze_emotions");
  const start = Buffer.byteLength("第1章 山雨\r\n阿岚说：“");
  expect(first.scope.kind).toBe("selection");
  expect(first.scope.range).toEqual({start,end:start+Buffer.byteLength("我们走吧。")});
  expect(second).toEqual(first);
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "analyze_emotions").map(c => c.args.refresh))).toEqual([false,true]);
  await page.evaluate(() => {window.fixture.emotionMissing=true;});
  await region.getByRole("button",{name:"重新分析情绪"}).click();
  await expect(region).toContainText("Liudev");
  await expect(region).toContainText("喜悦");
  await page.reload();
  await openRightView(page,"assistant");
  await page.getByRole("button",{name:/查看本章情绪/}).click();
  await page.getByRole("region",{name:"本章情绪"}).getByRole("button").filter({hasText:"选区"}).click();
  await expect(region).toContainText("喜悦");
  expect(await calls(page,"analyze_emotions")).toEqual([]);
  expect(await calls(page,"chapter_analysis_edit")).toEqual([]);
  expect(await calls(page,"agent_start")).toEqual([]);
});

test("a local command leaves the assistant quote and draft intact with a chat model configured", async ({page}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&emotionModel=ready");
  await page.locator('[data-source-line="1"]').evaluate(line => {
    const range = document.createRange();
    range.selectNodeContents(line);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await page.getByRole("button", {name:"引用选中的原文"}).click();
  const reference = page.locator('[data-slot="composer-reference"]');
  await expect(reference).toContainText("我们走吧");
  await runCommand(page, "保留引用和草稿 ");
  await expect(page.getByRole("region",{name:"本章情绪"})).toContainText("第 2 行");
  await expect(reference).toContainText("我们走吧");
  expect(await calls(page,"agent_start")).toEqual([]);
  const [target] = await calls(page, "analyze_emotions");
  expect(target.scope).toEqual({kind:"chapter"});
  expect(Object.keys(target).sort()).toEqual(["revision","scope","source"]);
});

test("a saved attribution revision reuses emotions at the same range", async ({page}) => {
  await page.goto(fixture + "&groupSpeech=1&emotionModel=ready");
  await runCommand(page);
  const results = page.getByRole("region",{name:"本章情绪"});
  await results.getByRole("button").filter({hasText:"第 2 行"}).click();
  const passage = page.getByRole("region",{name:"片段情绪"});
  await expect(passage).toContainText("喜悦");
  await page.locator("#segment-kind").selectOption("thought");
  await expect.poll(async () => page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_emotions").at(-1)?.args.revision)).toBe(2);
  await expect(passage).toContainText("喜悦");
  await runCommand(page);
  await expect(results).toContainText("第 2 行");
  expect(await calls(page, "analyze_emotions")).toHaveLength(1);
});

test("complete chapter restores in the reader and assistant without weights or new inference", async ({page}) => {
  const url = fixture + "&groupSpeech=1";
  await page.goto(url + "&emotionModel=ready");
  await runCommand(page);
  const results = page.getByRole("region",{name:"本章情绪"});
  await expect(results).toContainText("情绪不明确");
  await page.getByRole("treeitem", {name:/第2章 山雨/}).click();
  await expect(results).toBeHidden();
  await expect(page.getByRole("button",{name:/查看本章情绪/})).toBeHidden();
  await page.getByRole("treeitem", {name:/第1章 山雨/}).click();
  await openRightView(page,"assistant");
  await page.getByRole("button",{name:/查看本章情绪/}).click();
  await expect(results).toContainText("情绪不明确");
  expect(await calls(page,"analyze_emotions")).toHaveLength(1);
  await page.goto(url + "&emotionModel=missing");
  await page.locator("[data-segment-id]").nth(1).hover();
  await expect(page.locator('[data-source-actions="segment"]')).toContainText("喜悦");
  await page.keyboard.press("Escape");
  await runCommand(page);
  await expect(results).toContainText("情绪不明确");
  await expect(results).toContainText("中性");
  expect(await calls(page,"analyze_emotions")).toEqual([]);
  expect(await calls(page,"prepare_model")).toEqual([]);
});

test("an extra selection never replaces its containing passage after reopening", async ({page}) => {
  await page.goto(fixture + "&groupSpeech=1&emotionModel=ready");
  await selectText(page.locator("[data-segment-id]").nth(1), "沿街");
  await page.locator('[data-source-actions="selection"]').getByRole("button",{name:"分析情绪"}).click();
  const passage = page.getByRole("region",{name:"片段情绪"});
  await expect(passage).toContainText("喜悦");
  const [target] = await calls(page, "analyze_emotions");
  await page.reload();
  await openRightView(page,"assistant");
  await page.getByRole("button",{name:/查看本章情绪/}).click();
  await page.getByRole("region",{name:"本章情绪"}).getByRole("button").filter({hasText:"选区"}).click();
  await expect(passage).toContainText("喜悦");
  await expect(page.locator("#segment-kind")).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_analysis_excerpt").at(-1)?.args.range)).toEqual(target.scope.range);
  await page.locator("[data-segment-id]").nth(1).hover();
  await expect(page.locator('[data-source-actions="segment"]')).toContainText("分析情绪");
  expect(await calls(page,"analyze_emotions")).toEqual([]);
});

test("a failed restore is retryable and never starts inference", async ({page}) => {
  await page.goto(fixture + "&groupSpeech=1&emotionModel=ready");
  await runCommand(page);
  const results = page.getByRole("region",{name:"本章情绪"});
  await expect(results).toContainText("情绪不明确");
  await page.getByRole("treeitem", {name:/第2章 山雨/}).click();
  await expect(results).toBeHidden();
  await page.evaluate(() => { window.fixture.failEmotionRead = true; });
  await page.getByRole("treeitem", {name:/第1章 山雨/}).click();
  await openRightView(page,"assistant");
  await expect(results).toContainText("无法读取已保存的情绪结果");
  await page.evaluate(() => { window.fixture.failEmotionRead = false; });
  await results.getByRole("button",{name:"重试"}).click();
  await page.getByRole("button",{name:/查看本章情绪/}).click();
  await expect(results).toContainText("情绪不明确");
  expect(await calls(page,"analyze_emotions")).toHaveLength(1);
});

test("a failed stop stays retryable and a completed commit wins a stop race", async ({page}) => {
  await page.goto(fixture + "&emotionModel=ready");
  await page.evaluate(() => {window.fixture.delayEmotion = true; window.fixture.failEmotionStop = true;});
  await runCommand(page);
  const results = page.getByRole("region",{name:"本章情绪"});
  await expect(results).toContainText("0 / 4");
  const stop = results.getByRole("button",{name:"停止"});
  await stop.click();
  await expect(results).toContainText("未能停止情绪分析");
  await page.evaluate(() => {window.fixture.failEmotionStop = false;});
  await stop.click();
  await expect(results).toContainText("正在停止");
  await page.evaluate(() => window.fixture.releaseEmotion(true));
  await expect(results).toContainText("喜悦");
  await runCommand(page);
  await expect(results).toContainText("喜悦");
  expect(await calls(page,"analyze_emotions")).toHaveLength(1);
});

test("stale attribution falls back to current lines, including result navigation", async ({page}) => {
  await page.goto(fixture + "&groupSpeech=1&emotionModel=ready");
  await expect(page.locator("[data-segment-id]").first()).toBeVisible();
  await page.evaluate(() => {window.fixture.staleAnalysis = true;});
  await page.getByRole("treeitem",{name:/第2章 山雨/}).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_emotions").at(-1)?.args.source.chapterId)).toBe("chapter-1");
  await page.getByRole("treeitem",{name:/第1章 山雨/}).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_emotions").at(-1)?.args.source.chapterId)).toBe("chapter-0");
  await expect(page.locator("[data-segment-id]")).toHaveCount(0);
  await runCommand(page);
  const results = page.getByRole("region",{name:"本章情绪"});
  await results.getByRole("button").filter({hasText:"第 2 行"}).click();
  await expect(page.getByRole("region",{name:"片段情绪"})).toContainText("喜悦");
  await expect(page.locator("#segment-kind")).toBeHidden();
  expect(await calls(page,"agent_start")).toEqual([]);
});

test("assigning part of the inspected passage clears the obsolete emotion target", async ({page}) => {
  await page.goto(fixture + "&groupSpeech=1&emotionModel=ready");
  const segment = page.locator("[data-segment-id]").nth(1);
  await segment.hover();
  await page.locator('[data-source-actions="segment"]').getByRole("button",{name:"分析情绪"}).click();
  const inspector = page.getByRole("region",{name:"片段情绪"});
  await expect(inspector).toContainText("喜悦");
  await selectText(segment, "沿街");
  await page.locator('[data-source-actions="selection"]').getByRole("button",{name:"归属给角色"}).click();
  const dialog = page.getByRole("dialog",{name:"归属给角色"});
  await dialog.getByLabel("说话人").selectOption({label:"阿岚"});
  await dialog.getByRole("button",{name:"保存归属"}).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_emotions").at(-1)?.args.revision)).toBe(2);
  await expect(page.locator("#segment-kind")).toBeHidden();
  await expect(inspector).toBeHidden();
  expect(await calls(page, "analyze_emotions")).toHaveLength(1);
});

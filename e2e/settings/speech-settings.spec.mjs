import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

const SPEECH = "/settings?fixture=desktop&speechCandidates=1&section=speech";
const MODELS = "/models?fixture=desktop";
const section = (page) => page.locator('[data-slot="settings-speech"]');
const list = (page) => section(page).getByRole("list", { name: "自动选择顺序" });
const rows = (page) => list(page).getByRole("listitem");
const names = (page) => rows(page).evaluateAll((items) => items.map((item) => item.querySelector("p")?.textContent.trim()));
const saves = (page) => page.evaluate(() => window.fixture.calls.filter((call) => call.command === "speech_model_order_save").map((call) => call.args.order));
// 菜单项限定在它自己的菜单里：上一个菜单的退场动画期间仍留在 DOM 中。
const item = (page, name, label) => page.getByRole("menu", { name: `「${name}」的排序操作` }).getByRole("menuitem", { name: label, exact: true });
const MOSS = "MOSS Nano";
const QWEN = "Qwen3 1.7B · 预置";
const openMenu = async (page, name, label) => {
  await page.getByRole("button", { name: `「${name}」的排序操作` }).click();
  await item(page, name, label).click();
};
const narrator = (page) => section(page).getByText(/^默认旁白/);
const categories = (page) => page.getByRole("navigation", { name: "设置分类" });
const AUTOMATIC = ["Kokoro", MOSS, QWEN];
const key = (backend, model) => ({ backend, model });
const inSpeech = (url) => url.pathname === "/settings" && url.searchParams.get("section") === "speech";
const fits = (page) => section(page).evaluate((element) => {
  const right = element.getBoundingClientRect().right;
  const visible = (node) => node.clientWidth > 0 && getComputedStyle(node).overflowX === "visible";
  const clipped = [...element.querySelectorAll("*")].filter((node) => visible(node) && node.scrollWidth > node.clientWidth + 1).map((node) => node.outerHTML.slice(0, 80));
  const outside = [...element.querySelectorAll("button, a, [role='combobox']")].filter((node) => node.getBoundingClientRect().right > right + 1).length;
  return { clipped, outside };
});

test("speech settings list the automatic order with the narrator it selects", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(SPEECH);
  await expect(page.locator('[data-slot="settings-content"]').getByRole("heading", { name: "朗读设置", exact: true })).toBeFocused();
  await expect(categories(page).getByRole("link", { name: "朗读设置" })).toHaveAttribute("aria-current", "page");
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);
  await expect(narrator(page)).toContainText("Kokoro");
  await expect(narrator(page)).toContainText("Heart");
  // 系统顺序下没有手动排序的痕迹。
  await expect(page.getByText("已手动排序", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "恢复自动顺序", exact: true })).toHaveCount(0);
  // 每行写明依据：设备、验证情况与起播耗时。
  await expect(rows(page).nth(0)).toContainText("CPU · 兼容性已验证 · 起播 2.1 秒");
  await expect(rows(page).nth(1)).toContainText("CPU · 兼容性已验证 · 起播 0.9 秒");
  await expect(rows(page).nth(2)).toContainText("CPU · 兼容性未验证 · 起播 3.4 秒");
  // 不参与自动选择的模型列在后方并说明原因。
  await expect(section(page).getByRole("heading", { name: "尚不参与自动选择" })).toBeVisible();
  await expect(section(page).getByText("CosyVoice 3", { exact: true })).toBeVisible();
  await expect(section(page).getByText("需下载 4.1 GB · 兼容性已验证，准备后可自动使用")).toBeVisible();
  const prepare = section(page).getByRole("link", { name: "前往准备", exact: true });
  await expect(prepare).toHaveAttribute("href", /\/models\?model=cosyvoice3%2Fcosyvoice-0\.5b/);
  // 行菜单通向模型中心里对应的模型。
  await page.getByRole("button", { name: "「Kokoro」的排序操作" }).click();
  await expect(page.getByRole("menuitem", { name: "在模型中心查看" })).toHaveAttribute("href", /\/models\?model=kokoro%2Fkokoro/);
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
});

test("inactive models show a muted grip without enabling sorting", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(SPEECH);
  const inactive = section(page).getByRole("listitem").filter({ hasText: "CosyVoice 3" });
  const grip = inactive.locator(":scope > span").first();
  const active = rows(page).first().locator(":scope > span").first();
  await expect(grip.locator("svg")).toBeVisible();
  await expect(grip).toHaveAttribute("aria-hidden", "true");
  await expect(grip).toHaveCSS("cursor", "default");
  expect(await grip.evaluate(el => Number(getComputedStyle(el).opacity))).toBeLessThan(1);
  const icon = await grip.locator("svg").boundingBox();
  const reference = await active.locator("svg").boundingBox();
  expect(icon.x).toBeCloseTo(reference.x, 0);
  expect(icon.width).toEqual(reference.width);
  const prepare = inactive.getByRole("link", { name: "前往准备" });
  await prepare.focus();
  await grip.evaluate(el => el.focus());
  await expect(prepare).toBeFocused();
  await prepare.press("Shift+Tab");
  await expect(grip).not.toBeFocused();
  await grip.dragTo(active);
  expect(await names(page)).toEqual(AUTOMATIC);
  expect(await saves(page)).toEqual([]);
});

test("the row menu reorders, saves and restores the automatic order", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(SPEECH);
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);

  // 首行不能上移或置顶，末行不能下移。
  await page.getByRole("button", { name: "「Kokoro」的排序操作" }).click();
  await expect(item(page, "Kokoro", "上移")).toBeDisabled();
  await expect(item(page, "Kokoro", "置顶")).toBeDisabled();
  await expect(item(page, "Kokoro", "下移")).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `「${QWEN}」的排序操作` }).click();
  await expect(item(page, QWEN, "下移")).toBeDisabled();
  await page.keyboard.press("Escape");

  await openMenu(page, MOSS, "上移");
  await expect.poll(() => names(page)).toEqual([MOSS, "Kokoro", QWEN]);
  await expect.poll(() => saves(page)).toEqual([[key("moss", "nano-candle"), key("kokoro", "kokoro"), key("qwen3", "qwen3-1.7b-fixed")]]);
  // 保存的只是参与自动选择的模型，不包含尚未就绪的那一个。
  await expect(page.getByText("已手动排序", { exact: true })).toBeVisible();
  await expect(narrator(page)).toContainText(MOSS);

  await openMenu(page, QWEN, "置顶");
  await expect.poll(() => names(page)).toEqual([QWEN, MOSS, "Kokoro"]);
  await expect(narrator(page)).toContainText(QWEN);

  await page.getByRole("button", { name: "恢复自动顺序", exact: true }).click();
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);
  await expect.poll(() => saves(page).then((all) => all.at(-1))).toEqual([]);
  await expect(page.getByText("已手动排序", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "恢复自动顺序", exact: true })).toHaveCount(0);
  await expect(narrator(page)).toContainText("Kokoro");
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
});

test("the order can be changed with the keyboard or by dragging", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(SPEECH);
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);

  // 键盘：聚焦某一行，空格抓取，方向键移动，空格放下。
  await rows(page).nth(0).focus();
  await page.keyboard.press(" ");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press(" ");
  await expect.poll(() => names(page)).toEqual([MOSS, "Kokoro", QWEN]);
  await expect.poll(() => saves(page)).toEqual([[key("moss", "nano-candle"), key("kokoro", "kokoro"), key("qwen3", "qwen3-1.7b-fixed")]]);

  // 拖动：抓住首行的手柄，拖到末行下方。
  await page.waitForTimeout(400);
  const handle = await rows(page).nth(0).locator(":scope > span").first().boundingBox();
  const last = await rows(page).nth(2).boundingBox();
  const x = handle.x + handle.width / 2;
  await page.mouse.move(x, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, handle.y + 12, { steps: 4 });
  await page.mouse.move(x, last.y + last.height - 4, { steps: 12 });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["Kokoro", QWEN, MOSS]);
  await expect.poll(() => saves(page).then((all) => all.at(-1))).toEqual([key("kokoro", "kokoro"), key("qwen3", "qwen3-1.7b-fixed"), key("moss", "nano-candle")]);
  await page.close();
});

test("a failed save keeps the previous order and a failed read can be retried", async ({ flowBrowser: browser }, testInfo) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(SPEECH);
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);

  await page.evaluate(() => { window.fixture.failSpeechOrder = true; });
  await openMenu(page, MOSS, "上移");
  await expect(section(page).getByText("顺序未能保存，已恢复为调整前的顺序，请重试。")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);
  await expect(page.getByText("已手动排序", { exact: true })).toHaveCount(0);

  // 切换书籍语言会重新读取；读取失败时提示并允许重试，恢复后按新语言列出。
  await page.getByRole("combobox", { name: "书籍语言" }).click();
  await page.getByRole("option", { name: "英语", exact: true }).click();
  await expect(section(page).getByText("朗读模型读取失败", { exact: true })).toBeVisible();
  await expect(list(page)).toHaveCount(0);
  // 读取失败不等于没有可朗读的模型：不再下「还没有可用于朗读的模型」的结论。
  await expect(narrator(page)).toHaveCount(0);
  await expect(section(page).getByText("还没有可用于朗读的模型", { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("speech-read-failed.png") });
  await page.evaluate(() => { window.fixture.failSpeechOrder = false; });
  await section(page).getByRole("button", { name: "重试读取", exact: true }).click();
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);
  await expect(page.getByRole("combobox", { name: "书籍语言" })).toHaveText("英语");
  await page.close();
});

test("another book language moves unsuitable models out of the order", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.goto(SPEECH);
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);
  await page.getByRole("combobox", { name: "书籍语言" }).click();
  await page.getByRole("option", { name: "其他语言", exact: true }).click();
  await expect.poll(() => names(page)).toEqual([MOSS, QWEN]);
  await expect(narrator(page)).toContainText(MOSS);
  await expect(section(page).getByText("不适用于其他语言书籍", { exact: false })).toBeVisible();
  // 已就绪只是不适用的模型不需要去准备。
  await expect(section(page).getByRole("link", { name: "前往准备", exact: true })).toHaveCount(1);

  // 切到别的分区再回来，语言选择还在。
  await categories(page).getByRole("link", { name: "通用设置" }).click();
  await categories(page).getByRole("link", { name: "朗读设置" }).click();
  await expect(page.getByRole("combobox", { name: "书籍语言" })).toHaveText("其他语言");
  await expect.poll(() => names(page)).toEqual([MOSS, QWEN]);
  await openMenu(page, QWEN, "置顶");
  await expect.poll(() => saves(page)).toEqual([[key("qwen3", "qwen3-1.7b-fixed"), key("moss", "nano-candle")]]);
  await page.close();
});

test("the model center opens speech preferences while book settings focus on voice selection", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(`${MODELS}&listenDownload=1`);
  await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
  const opener = page.locator('[data-settings-opener="speech"]');
  await opener.click();
  await expect(page).toHaveURL(inSpeech);
  await expect(page.locator('[data-slot="settings-content"]').getByRole("heading", { name: "朗读设置", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "退出设置", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/models");
  await expect(opener).toBeFocused();
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();

  const book = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await book.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  await book.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const dialog = book.getByRole("dialog", { name: "本书音频设置" });
  await expect(dialog.getByRole("button", { name: "模型优先级" })).toHaveCount(0);
  await expect(dialog.getByRole("combobox",{name:"选择音色"})).toBeVisible();
  assert.deepEqual(await book.evaluate(() => window.fixture.unexpected), []);
  await book.close();
});

test("the model center marks the recommended model in its row instead of a top panel", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(`${MODELS}&listenDownload=1`);
  await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
  await expect(page.getByRole("region", { name: "本机模型推荐" })).toHaveCount(0);
  const badge = page.locator('[data-slot="model-recommendation"]');
  await expect(badge).toHaveCount(1);
  await expect(badge).toHaveText("推荐先准备");
  const row = page.getByRole("row", { name: /Kokoro/ });
  await expect(row).toContainText("测评数据不足，优先使用兼容的轻量模型。");
  await expect(page.locator('[data-slot="model-recommendation-blocked"]')).toHaveCount(0);
  // 卡片视图里标记与依据跟在状态后面。
  await page.getByRole("button", { name: "卡片视图", exact: true }).click();
  const card = page.locator('[data-slot="list-cards"] li').filter({ hasText: "Kokoro" });
  await expect(card.locator('[data-slot="model-recommendation"]')).toHaveText("推荐先准备");
  await expect(card).toContainText("测评数据不足，优先使用兼容的轻量模型。");

  // 推荐被阻碍时说明原因，不再给任何模型加标记。
  await page.goto(`${MODELS}&listenDownload=1&recommendationDiskBlock=1`);
  await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
  await expect(page.locator('[data-slot="model-recommendation-blocked"]')).toContainText("模型缓存卷的可用空间不足。");
  await expect(badge).toHaveCount(0);

  // 模型都已就绪时既没有推荐也没有阻碍提示。
  await page.goto(MODELS);
  await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
  await expect(badge).toHaveCount(0);
  await expect(page.locator('[data-slot="model-recommendation-blocked"]')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
});

test("the model center opens a speech row on its own model", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(SPEECH);
  await section(page).getByRole("link", { name: "前往准备", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/models" && url.searchParams.get("model") === "cosyvoice3/cosyvoice-0.5b");
  await expect(page.getByRole("dialog")).toContainText("CosyVoice 3");
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
});

test("speech settings fit zh and en in light and dark", async ({ flowBrowser: browser }, testInfo) => {
  for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
    const en = locale === "en";
    await page.goto(`${SPEECH}&locale=${locale}&theme=${theme}`);
    const order = en ? "Automatic selection order" : "自动选择顺序";
    await expect(section(page).getByRole("list", { name: order })).toBeVisible();
    await expect(section(page).getByRole("heading", { name: order, exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), theme === "dark");
    await page.screenshot({ path: testInfo.outputPath(`speech-${locale}-${theme}.png`), animations: "disabled" });
    // 手动排序后标题行多出状态与恢复按钮，行与按钮都要完整落在内容列里。
    await page.getByRole("button", { name: en ? `Order actions for "${MOSS}"` : `「${MOSS}」的排序操作` }).click();
    await page.getByRole("menuitem", { name: en ? "Move up" : "上移", exact: true }).click();
    await expect(page.getByText(en ? "Manually ordered" : "已手动排序", { exact: true })).toBeVisible();
    await page.getByRole("menu").waitFor({ state: "hidden" });
    assert.deepEqual(await fits(page), { clipped: [], outside: 0 }, `${locale}/${theme}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.screenshot({ path: testInfo.outputPath(`speech-${locale}-${theme}-customized.png`), animations: "disabled" });
    await page.close();
  }
  // 窄窗口：语言选择换到说明下方，操作列不被挤掉。
  const page = await browser.newPage({ viewport: { width: 720, height: 520 } });
  await page.goto(SPEECH);
  await openMenu(page, MOSS, "上移");
  await expect(page.getByText("已手动排序", { exact: true })).toBeVisible();
  await page.getByRole("menu").waitFor({ state: "hidden" });
  assert.deepEqual(await fits(page), { clipped: [], outside: 0 }, "720x520");
  await page.screenshot({ path: testInfo.outputPath("speech-narrow.png"), animations: "disabled" });
  await page.close();
});

test("speech settings switch narration tone analysis mode, recover from errors, and follow host events", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(`${SPEECH}&emotionModel=1&traits`);
  const styleSection = page.locator('[data-slot="settings-style-analysis"]');
  const trigger = styleSection.getByRole("combobox", { name: "朗读语气分析方式" });
  await expect(trigger).toContainText("LLM 分析");
  const emotionPrompt = styleSection.locator('[data-slot="inline-model-prompt"]');
  await expect(emotionPrompt).toBeVisible();
  await expect(emotionPrompt).toContainText("Liudev RoBERTa");
  await expect(emotionPrompt.getByRole("link", { name: "模型中心" })).toBeVisible();

  await expect(emotionPrompt).toContainText("未下载");
  await trigger.click();
  await expect(page.getByRole("option")).toHaveText(["LLM 分析", "暂不分析"]);
  await page.keyboard.press("Escape");
  const automatic = styleSection.getByRole("checkbox", { name: /就绪后自动切换/ });
  await expect(automatic).toBeChecked();
  await automatic.click();
  await expect(automatic).not.toBeChecked();
  await expect(trigger).toContainText("LLM 分析");
  await expect.poll(() =>
    page.evaluate(() =>
      window.fixture.calls
        .filter((call) => call.command === "style_analysis_mode" && call.args.mode != null)
        .map((call) => call.args.mode),
    ),
  ).toEqual(["llm"]);

  // External host change updates the selector.
  await page.evaluate(() => window.fixture.emitStyleAnalysisModeChanged("local_only"));
  await expect(trigger).toContainText("暂不分析");

  // Failed save shows alert while keeping the confirmed mode.
  await page.evaluate(() => { window.fixture.failStyleModeSave = true; });
  await trigger.click();
  await page.getByRole("option", { name: "LLM 分析" }).click();
  await expect(styleSection.getByRole("alert")).toContainText("朗读语气分析方式保存失败，请重试。");
  await expect(trigger).toHaveAttribute("aria-invalid", "true");
  await expect(trigger).toHaveAccessibleDescription(/朗读语气分析方式保存失败，请重试/);
  await expect(trigger).toContainText("暂不分析");

  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
});

test("tone model shows one transfer and follows readiness without rewriting preferences", async ({ flowBrowser }, testInfo) => {
  const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(SPEECH + "&emotionModel=missing");
  const panel = page.locator('[data-slot="settings-style-analysis"]');
  const trigger = panel.getByRole("combobox");
  const prompt = panel.locator('[data-slot="inline-model-prompt"]');
  const publish = state => page.evaluate(value => window.fixture.publishEmotion(value), state);
  const changes = () => page.evaluate(() => window.fixture.calls.filter(c =>
    c.command === "style_analysis_mode" && c.args.mode != null).map(c => c.args.mode));
  await expect(trigger).toHaveText("LLM 分析");
  const transfer = { current_file: "model.safetensors", total_bytes: 410000000, downloaded_bytes: 275520000 };
  await publish({ Downloading: { ...transfer, stalled: true, bytes_per_second: 1000, remaining_seconds: 90 } });
  await expect(prompt.getByRole("progressbar")).toHaveCount(1);
  await expect(prompt.getByText("下载中", { exact: true })).toHaveCount(1);
  await expect(prompt.getByText("67.2%", { exact: true })).toHaveCount(1);
  await expect(prompt).toContainText("276 MB / 410 MB");
  await expect(prompt).not.toContainText("model.safetensors");
  await expect(prompt).not.toContainText("/s");
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: testInfo.outputPath("tone-transfer.png"), animations: "disabled" });
  const activity = { phase: "Transferring", platform: "ModelScope", received_bytes: 12000000, durable_bytes: 0, verified_bytes: 0, verification_total: 0 };
  await publish({ Downloading: { ...transfer, activity, stalled: true, bytes_per_second: 1000, remaining_seconds: 90 } });
  await expect(prompt).toContainText("魔搭");
  await expect(prompt).toContainText("当前文件本次已接收 12 MB");
  await expect(prompt).toContainText("67.2%");
  await expect(prompt).not.toContainText("/s");
  await publish({ Downloading: { ...transfer, activity: { ...activity, switched: true, platform: "MirrorNet" }, stalled: false } });
  await expect(prompt).toContainText("已换源 · hf-mirror.net");
  await expect(prompt).not.toContainText("魔搭");
  await expect(prompt).toContainText("67.2%");
  await publish({ Downloading: { ...transfer, total_bytes: null, stalled: false } });
  await expect(prompt).not.toContainText("魔搭");
  await expect(prompt).not.toContainText("本次已接收");
  await expect(prompt).not.toContainText("%");
  await expect(prompt.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow", /.+/);
  await prompt.getByRole("button", { name: "暂停" }).click();
  await expect(prompt.getByText("已暂停", { exact: true })).toHaveCount(1);
  await prompt.getByRole("button", { name: "继续下载" }).click();
  await page.getByRole("button", { name: "开始准备" }).click();
  await expect(prompt).toHaveCount(0);
  await expect(panel).toContainText("已下载");
  await expect(panel).toContainText("Liudev RoBERTa");
  await expect(trigger).toHaveText("本地分析");
  await trigger.click();
  await expect(page.getByRole("option")).toHaveText(["本地分析", "LLM 分析"]);
  await page.keyboard.press("Escape");
  expect(await changes()).toEqual([]);
  const fallback = panel.getByRole("checkbox", { name: /不可用时改用/ });
  await expect(fallback).toBeChecked();
  await fallback.click();
  await expect(fallback).not.toBeChecked();
  await publish({ Missing: { missing_bytes: 410000000 } });
  await expect(trigger).toHaveText("暂不分析");
  await expect(panel).toContainText("未下载");
  await expect(panel.getByRole("checkbox")).toHaveCount(0);
  expect(await changes()).toEqual(["local_only"]);
  await trigger.click();
  await page.getByRole("option", { name: "LLM 分析" }).click();
  await panel.getByRole("checkbox").click();
  await expect(panel.getByRole("checkbox")).toBeChecked();
  expect(await changes()).toEqual(["local_only", "llm", "prefer_local"]);
});

test("tone model read errors stay distinct from missing files and an explicit LLM choice survives download", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 560 } });
  await page.goto(SPEECH + "&emotionModel=missing&styleMode=llm&modelListFailure&locale=en&theme=dark");
  const panel = page.locator('[data-slot="settings-style-analysis"]');
  const trigger = panel.getByRole("combobox");
  await expect(panel.getByRole("alert")).toContainText("Could not check the local model.");
  await expect(trigger).toBeDisabled();
  await expect(panel).not.toContainText("Not downloaded");
  await page.evaluate(() => { window.fixture.failModelRead = false; });
  await panel.getByRole("alert").getByRole("button").click();
  await expect(trigger).toHaveText("LLM analysis");
  await expect(panel.getByRole("checkbox")).not.toBeChecked();
  await page.evaluate(() => window.fixture.publishEmotion("Ready"));
  await expect(panel).toContainText("Downloaded");
  await expect(trigger).toHaveText("LLM analysis");
  await expect(panel.getByRole("checkbox")).toHaveCount(0);
  await trigger.click();
  await page.getByRole("option", { name: "Local analysis" }).click();
  await expect(panel.getByRole("checkbox")).not.toBeChecked();
  expect(await page.evaluate(() => window.fixture.calls.filter(c =>
    c.command === "style_analysis_mode" && c.args.mode != null).map(c => c.args.mode))).toEqual(["local_only"]);
  // The checkbox uses a larger transparent hit area. Check the visible controls and label.
  expect(await panel.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth + 1 &&
      [...el.querySelectorAll("label, [role=combobox], [role=checkbox]")].every(control => {
        const rect = control.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      });
  })).toBe(true);
});

test("tone preferences recover from a failed read without displaying the default", async ({ flowBrowser: browser }, testInfo) => {
  const page = await browser.newPage({ viewport: { width: 720, height: 560 } });
  await page.goto(`${SPEECH}&styleModeReadFailure&styleMode=local_only&emotionModel=1`);
  const settings = page.locator('[data-slot="settings-style-analysis"]');
  const trigger = settings.getByRole("combobox", { name: "朗读语气分析方式" });
  await expect(trigger).toBeDisabled();
  await expect(trigger).toHaveAttribute("aria-invalid", "true");
  await expect(trigger).toHaveAccessibleDescription(/朗读语气分析方式读取失败/);
  await expect(trigger).toContainText("尚未读取");
  await page.evaluate(() => { window.fixture.failStyleModeRead = false; });
  await settings.getByRole("button", { name: "重试读取" }).click();
  await expect(trigger).toBeEnabled();
  await expect(trigger).not.toHaveAttribute("aria-invalid", "true");
  await expect(trigger).toContainText("暂不分析");
  await expect(settings).not.toContainText("自动由 LLM");
  await settings.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("style-mode-retry.png"), animations: "disabled" });
  await page.close();
});

test("reading preference preserves manual order and rolls back a failed save", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 800, height: 600 } });
  await page.goto(SPEECH);
  const mode = page.getByRole("radiogroup", { name: "朗读偏好" });
  const speed = mode.getByRole("radio", { name: "速度优先" });
  await expect(mode.getByRole("radio", { name: "均衡" })).toBeChecked();
  await expect(section(page)).toContainText("测评数据不足");
  await openMenu(page, MOSS, "上移");
  await expect.poll(() => names(page)).toEqual([MOSS, "Kokoro", QWEN]);
  await speed.check();
  await expect(speed).toBeChecked();
  await expect(section(page)).toContainText("按手动顺序选择");
  await page.getByRole("button", { name: "恢复自动顺序", exact: true }).click();
  await expect.poll(() => names(page)).toEqual(AUTOMATIC);
  await expect(speed).toBeChecked();
  await page.evaluate(() => { window.fixture.failSpeechOrder = true; });
  await mode.getByRole("radio", { name: "音质优先" }).click();
  await expect(section(page)).toContainText("朗读偏好保存失败");
  await expect(speed).toBeChecked();
  await page.close();
});

test("speech order follows paused resources instead of quoting a full download", async ({ page }) => {
  await page.goto(SPEECH);
  const row = section(page).getByRole("listitem").filter({ hasText: "CosyVoice 3" });
  await expect(row).toContainText("需下载 4.1 GB");
  await page.evaluate(() => window.fixture.modelChannel.onmessage({
    type: "update",
    update: { backend: "cosyvoice3", model: "cosyvoice-0.5b", task_id: 1, sequence: 1,
      state: { Paused: { total_bytes: 4100000000, downloaded_bytes: 500, current_file: "weights" } } },
  }));
  await expect(row).toContainText("已暂停");
  await expect(row).not.toContainText("需下载");
  await expect(row.getByRole("link", { name: "查看详情" })).toBeVisible();
});

test("Chinese sentence splitting defaults to WeTTS, falls back offline and respects saved rules", async ({flowBrowser: browser}) => {
  const page=await browser.newPage({viewport:{width:900,height:680}});
  await page.goto(SPEECH+"&prosodyModel");
  const field=page.locator('[data-slot="sentence-break-settings"]');
  const select=field.getByRole("combobox",{name:"中文断句"});
  await expect(select).toContainText("WeTTS（推荐）");
  await expect(field).toContainText("当前按规则断句");
  await select.click();
  await page.getByRole("option",{name:"仅用规则"}).click();
  await expect(select).toContainText("仅用规则");
  await expect(field.getByRole("button",{name:/下载/})).toHaveCount(0);
  await page.reload();
  await expect(select).toContainText("仅用规则");
  await page.evaluate(()=>{window.fixture.breakSaveFailed=true});
  await select.click();
  await page.getByRole("option",{name:/WeTTS/}).click();
  await expect(field.getByRole("alert")).toContainText("保存失败");
  await expect(select).toContainText("仅用规则");
  expect(await page.evaluate(()=>window.fixture.calls.some(c=>/start_model|download_model/.test(c.command)))).toBe(false);
  await page.close();
});

import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

test("resource-states", async ({ flowBrowser: browser }) => {
try {
  for (const [path, error] of [["voices", "预置音色读取失败"], ["models", "模型目录读取失败"]]) {
    const page = await browser.newPage();
    const releaseModelRead = () => page.waitForFunction(() => {
      const release = window.fixture.releaseModelRead;
      if (!release) return false;
      window.fixture.releaseModelRead = null;
      release();
      return true;
    });
    await page.goto(`http://localhost:1437/${path}?fixture=desktop&modelListFailure=1`);
    await page.getByText(error, { exact: true }).waitFor();
    assert.equal(await page.getByText("没有可用的预置音色", { exact: true }).count(), 0);
    assert.equal(await page.getByText("resource_read_failed").count(), 0);
    await page.evaluate(() => { window.fixture.failModelRead = false; });
    await page.getByRole("button", { name: "重试读取", exact: true }).click();
    await page.getByText(path === "voices" ? "Heart" : "Kokoro", { exact: true }).first().waitFor();
    await page.evaluate(() => {
      window.fixture.failModelRead = true;
      const ipc = window.__TAURI_INTERNALS__;
      const invoke = ipc.invoke;
      ipc.invoke = (name, ...args) => name === "subscribe_model_resources"
        ? new Promise((resolve) => { window.fixture.releaseModelRead = resolve; })
            .then(() => invoke.call(ipc, name, ...args))
        : invoke.call(ipc, name, ...args);
      window.fixture.modelChannel.onmessage({ type: "update", update: { backend: "kokoro", model: "kokoro", task_id: 1, sequence: 1, state: "Ready" } });
    });
    const toolbar = page.locator('[data-slot="list-toolbar"]');
    await expect(toolbar.getByRole("status")).toContainText(path === "voices" ? "正在读取预置音色…" : "正在读取模型目录…");
    const row = page.getByRole("button", { name: path === "voices" ? /^打开音色「Heart」/ : "Kokoro", exact: path === "models" });
    await expect(row).toBeVisible();
    await expect(page.locator('[data-slot="list-page"] [data-slot="skeleton"]')).toHaveCount(0);
    await releaseModelRead();
    await page.getByText(error, { exact: true }).waitFor();
    await expect(row).toBeVisible();
    await page.evaluate(() => { window.fixture.failModelRead = false; });
    await page.getByRole("button", { name: "重试读取", exact: true }).click();
    await releaseModelRead();
    await expect(page.getByText(error, { exact: true })).toHaveCount(0);
    await page.getByText(path === "voices" ? "Heart" : "Kokoro", { exact: true }).first().waitFor();
    await page.close();
  }
  const loading = await browser.newPage();
  await loading.goto("http://localhost:1437/voices?fixture=desktop&guideLoading=1");
  await loading.getByText("正在读取预置音色…", { exact: true }).waitFor();
  const results = loading.locator('[data-slot="list-page"] [data-slot="list-results"]');
  await expect(results).toHaveAttribute("aria-busy", "true");
  await expect(results.locator("ul > li")).toHaveCount(10);
  await expect(results.locator("button")).toHaveCount(0);
  await loading.getByRole("button", { name: "表格视图" }).click();
  await expect(results.locator("thead")).toContainText("所属模型");
  await expect(results.locator("tbody tr")).toHaveCount(6);
  await expect(results.locator("button")).toHaveCount(0);
  assert.equal(await loading.getByText("没有可用的预置音色").count(), 0);
  await loading.close();
  const empty = await browser.newPage();
  await empty.goto("http://localhost:1437/voices?fixture=desktop&emptyModelCatalog=1");
  await empty.getByText("没有可用的预置音色", { exact: true }).waitFor();
  await empty.getByRole("combobox", { name: "选择模型" }).click();
  await empty.getByRole("option", { name: "Kokoro", exact: true }).click();
  await empty.getByText("没有匹配的音色", { exact: true }).waitFor();
  await empty.getByRole("button", { name: "清除筛选" }).click();
  await empty.getByText("没有可用的预置音色", { exact: true }).waitFor();
  await empty.close();
  const filtered = await browser.newPage();
  await filtered.goto("http://localhost:1437/voices?fixture=desktop");
  await filtered.getByText("Heart", { exact: true }).first().waitFor();
  await filtered.getByRole("searchbox", { name: "搜索预置音色" }).fill("不存在");
  await filtered.getByText("没有匹配的音色", { exact: true }).waitFor();
  await filtered.locator('[data-app-state="search"]').getByRole("button", { name: "清除搜索" }).click();
  await filtered.getByText("Heart", { exact: true }).first().waitFor();
  await filtered.close();
  const long = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await long.goto("http://localhost:1437/voices?fixture=desktop&longVoiceNames=1");
  await long.getByRole("button", { name:"表格视图" }).click();
  const row = long.getByRole("button", { name: "打开音色「公开音色」的试听配置，模型：非常长的公开模型名称用于键盘识别和窄窗口完整展示" });
  await row.focus();
  assert.equal(await row.evaluate((element) => element === document.activeElement), true);
  assert.equal(await row.getByText("公开音色", { exact: true }).count(), 1);
  assert.equal(await long.evaluate(() => window.fixture.calls.some((call) => /start_voice_job|audition/.test(call.command))), false);
  await row.press("Enter");
  await long.locator('[data-slot="voice-inspector"]').waitFor();
  assert.equal(await long.evaluate(() => window.fixture.calls.some((call) => /start_voice_job|audition/.test(call.command))), false);
  await long.close();
  console.log("PASS resource loading, failure/retry, empty and search states");
} finally { await browser.close(); }
});

test("voice results keep their layout through loading, retry and search", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 520, height: 680 }, reducedMotion: "reduce" });
  await page.goto("/voices?fixture=desktop&library=library&holdVoiceRead=1&theme=dark");
  const results = page.locator('[data-slot="list-page"] [data-slot="list-results"]');
  const toolbar = page.locator('[data-slot="list-toolbar"]');
  const search = page.getByRole("searchbox", { name: "搜索音色库" });
  const skeleton = results.locator('[data-slot="skeleton"]').first();
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveCSS("animation-name", "none");
  await expect(results).toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "卡片视图" }).click();
  await expect(results.locator("ul > li")).toHaveCount(10);
  await expect(results.locator("button")).toHaveCount(0);
  const grid = results.locator("ul");
  const loadingColumns = await grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns);
  const loadingGrid = await grid.boundingBox();
  const toolbarBefore = await toolbar.boundingBox();

  await page.evaluate(() => {
    window.fixture.failVoiceRead = true;
    window.fixture.releaseVoiceRead();
  });
  const error = results.getByRole("alert");
  await expect(error).toContainText("无法读取音色库");
  await expect(results.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await error.getByRole("button", { name: "重试" }).click();
  await expect(skeleton).toBeVisible();
  await page.evaluate(() => {
    window.fixture.failVoiceRead = false;
    window.fixture.releaseVoiceRead();
  });
  await expect(results.getByRole("button", { name: "查看音色「山风」" })).toBeVisible();
  assert.equal(await grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns), loadingColumns);
  assert.equal((await grid.boundingBox()).y, loadingGrid.y);
  assert.equal((await toolbar.boundingBox()).y, toolbarBefore.y);

  await search.fill("不存在的音色");
  const empty = results.locator('[data-app-state="search"]');
  await expect(empty).toBeVisible();
  assert.equal((await results.boundingBox()).y,loadingGrid.y);
  await expect(results.locator("table, ul, [data-slot=list-pagination]")).toHaveCount(0);
  const offset = await empty.evaluate((element) => {
    const region = element.parentElement.getBoundingClientRect();
    const first = element.firstElementChild.getBoundingClientRect();
    const last = element.lastElementChild.getBoundingClientRect();
    return Math.abs((first.top + last.bottom - region.top - region.bottom) / 2);
  });
  assert.ok(offset <= 2, "search message is centered in the results region");
  await empty.getByRole("button", { name: "清除筛选" }).click();
  await expect(search).toHaveValue("");
  await expect(results.getByRole("button", { name: "查看音色「山风」" })).toBeVisible();
});

test("model catalogs share first-load skeletons and a centered result region", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 520, height: 680 }, reducedMotion: "reduce" });
  await page.goto("/models?fixture=desktop&holdCatalog=1&designAvailability=1&theme=dark");
  const results = page.locator('[data-slot="list-page"] [data-slot="list-results"]');
  const search = page.getByRole("searchbox", { name: "搜索模型" });
  await expect(results.locator("thead")).toContainText("模型名称");
  await expect(results.locator("tbody tr")).toHaveCount(6);
  await expect(results).toHaveAttribute("inert", "");
  await expect(search).toBeEnabled();
  await page.getByRole("tab", { name: "音色设计" }).click();
  await expect(results.locator("thead")).toContainText("引擎");
  await page.getByRole("button", { name: "卡片视图" }).click();
  await expect(results.locator("ul > li")).toHaveCount(10);
  await expect(results.locator("button")).toHaveCount(0);
  const finishRead = (failed) => page.waitForFunction((failed) => {
    const finish = window.fixture.releaseModelRead;
    if (!finish) return false;
    window.fixture.releaseModelRead = null;
    finish(failed);
    return true;
  }, failed);
  await finishRead(true);
  const error = results.getByRole("alert");
  await expect(error).toContainText("模型目录读取失败");
  await error.getByRole("button", { name: "重试", exact: true }).click();
  await expect(results.locator("ul > li")).toHaveCount(10);
  await finishRead(false);
  await expect(results.getByRole("button", { name: /Qwen Voice Design/ })).toBeVisible();
  await search.fill("未匹配的模型");
  const empty = results.locator('[data-app-state="search"]');
  await expect(empty).toContainText("没有匹配的模型");
  await expect(results.locator('[data-slot="list-pagination"]')).toHaveCount(0);
  const offset = await empty.evaluate((element) => {
    const region = element.parentElement.getBoundingClientRect();
    const first = element.firstElementChild.getBoundingClientRect();
    const last = element.lastElementChild.getBoundingClientRect();
    return Math.abs((first.top + last.bottom - region.top - region.bottom) / 2);
  });
  assert.ok(offset <= 2, "the model search state is centered within its results");
  await empty.getByRole("button", { name: "清除搜索" }).click();
  await expect(results.getByRole("button", { name: /Qwen Voice Design/ })).toBeVisible();
});

test("embedded lists show their own loading shapes", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto("/settings?section=speech&fixture=desktop&guideLoading=1");
  const order = page.locator('[data-slot="settings-speech"] [data-slot="list-results"]');
  await expect(order.locator("ul > li")).toHaveCount(3);
  await expect(order).toHaveAttribute("aria-busy", "true");

  await page.goto("/voices/design?fixture=desktop&holdCatalog=1");
  const candidates = page.locator("section").filter({ has: page.getByRole("heading", { name: "音色候选" }) }).locator('[data-slot="list-results"]');
  await expect(candidates.locator('[data-app-state="empty"]')).toContainText("还没有候选音色");
  const engine = page.getByRole("combobox", { name: "设计引擎" });
  await expect(engine).toBeDisabled();
  await expect(engine.locator("option:checked")).toHaveText("正在读取音色设计引擎…");
  await page.waitForFunction(() => {
    if (!window.fixture.releaseModelRead) return false;
    window.fixture.releaseModelRead(false);
    return true;
  });
  await expect(engine).toBeEnabled();
});

test("a model's clone link preselects that model on the narrow clone page", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 760, height: 680 } });
  await page.goto("/models?fixture=desktop&auditionForm&asrMissing");
  await page.getByRole("button", { name: "Other model", exact: true }).click();
  await page.getByRole("dialog", { name: "Other model" }).getByRole("link", { name: "音色克隆", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === "/voices/clone" && url.searchParams.get("model") === "kokoro/other");
  await expect(page.getByRole("heading", { level: 1, name: "音色克隆", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "导入音频", exact: true }).click();
  await page.getByRole("textbox", { name: "逐字稿", exact: true }).fill("核对模型选择。");
  await page.getByRole("checkbox", { name: "我已核对逐字稿与录音一致" }).check();
  await page.getByRole("checkbox", { name: "我有权使用这段录音克隆声音" }).check();
  await expect(page.getByRole("combobox", { name: "试听模型", exact: true })).toContainText("Other model");
  const stacked = await page.locator('[data-slot="voice-creation-columns"]').evaluate(grid => {
    const [editor, save] = grid.children;
    return save.getBoundingClientRect().top >= editor.getBoundingClientRect().bottom - 1;
  });
  expect(stacked).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => window.fixture.calls.some(({ command }) =>
    ["open_listen", "prepare_model", "start_voice_job", "save_voice_candidate"].includes(command)
  ))).toBe(false);
});

test("model preparation explains a space failure inside the active dialog", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 900, height: 680 } });
  try {
    await page.goto("http://localhost:1437/models?fixture=desktop&modelSpaceFailure=1");
    await page.getByRole("button", { name: "Kokoro", exact: true }).click();
    await page.getByRole("button", { name: "准备模型", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "准备模型资源", exact: true });
    await confirmation.getByRole("button", { name: "开始准备" }).click();
    await confirmation.getByRole("alert").filter({ hasText: "可用空间不足" }).waitFor();
    assert.equal(await page.getByText("模型操作未完成", { exact: true }).count(), 0);
    assert.equal(await confirmation.getByRole("button", { name: "存储设置", exact: true }).count(), 1);
    await confirmation.getByRole("button", { name: "取消", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(await page.getByText(/可用空间不足/).count(), 0);
  } finally {
    await browser.close();
  }
});

import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

test("settings-resource-matrix", async ({ flowBrowser: browser }) => {
const errors = [];
try {
  for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
    page.on("pageerror", error => errors.push(error.message));
    const en = locale === "en";
    await page.goto(`http://localhost:1437/project/fixture-project?fixture=desktop&storageFixture=1&locale=${locale}&theme=${theme}`);
    const chapter = page.locator('main[data-chapter-id="chapter-0"]'); await chapter.waitFor();
    const trigger = page.getByRole("button", { name: en ? "Settings" : "设置", exact: true });
    await trigger.focus(); await trigger.press("Enter");
    const dialog = page.locator('[data-slot="settings-layout"]'); await dialog.waitFor();
    assert.equal(await dialog.evaluate(el => getComputedStyle(el).padding), "0px");
    const links = dialog.locator('[data-slot="settings-navigation"] nav a');
    await expect(links).toHaveText(en
      ? ["General", "Reading", "Service connections", "Storage", "Keyboard shortcuts", "About"]
      : ["通用设置", "朗读设置", "服务连接", "存储管理", "快捷按键", "关于应用"]);
    const rows = await links.evaluateAll(items => items.map(item => ({
      left: item.querySelector("span").getBoundingClientRect().left,
      icon: item.querySelector("svg").getBoundingClientRect().width,
      top: item.getBoundingClientRect().top,
      bottom: item.getBoundingClientRect().bottom,
    })));
    expect(rows.every(row => row.left === rows[0].left && row.icon === 16)).toBe(true);
    const gaps = rows.slice(1).map((row, index) => row.top - rows[index].bottom);
    expect(new Set(gaps).size).toBe(1);
    const storage = dialog.getByRole("link", { name: en ? "Storage" : "存储管理", exact: true });
    await storage.focus(); await storage.press("Enter");
    assert.equal(await storage.getAttribute("aria-current"), "page");
    await expect(dialog.getByText(en ? "Directory" : "目录", { exact: true })).toHaveCount(0);
    assert.deepEqual(await storage.evaluate(el => { const style = getComputedStyle(el); return [style.height, style.paddingLeft, style.borderRadius]; }), ["32px", "8px", "10px"]);
    for (const name of en ? ["Choose model cache directory", "Choose application data directory", "Choose application cache directory"] : ["选择模型缓存目录", "选择应用数据目录", "选择应用缓存目录"]) {
      const control = dialog.getByRole("button", { name, exact: true });
      assert.equal(await control.isVisible(), true); assert.equal(await control.isEnabled(), true);
    }
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), theme === "dark");
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole("button", { name: en ? "Exit settings" : "退出设置", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(name => document.activeElement?.getAttribute("aria-label") === name, en ? "Settings" : "设置");
    await chapter.waitFor();
    assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.command === "update_engine_settings")), false);
    await page.close();
    const voices = await browser.newPage({ viewport: { width: 1024, height: 680 } });
    voices.on("pageerror", error => errors.push(error.message));
    await voices.goto(`http://localhost:1437/voices?fixture=desktop&locale=${locale}&theme=${theme}`);
    const select = voices.getByRole("combobox", { name: en ? "Select model" : "选择模型" });
    await select.focus(); await select.press("Enter");
    await voices.getByRole("option", { name: "Kokoro", exact: true }).click();
    assert.equal(new URL(voices.url()).searchParams.get("model"), "kokoro/kokoro");
    assert.equal(await voices.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await voices.evaluate(() => window.fixture.calls.some(call => /prepare_model|start_voice_job/.test(call.command))), false);
    await voices.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS settings and voice resource keyboard flows in four locale/theme combinations");
} finally { await browser.close(); }
});

test("settings use one centered content column and preferences stack in tight space", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.goto("/settings?fixture=desktop&storageFixture=1&section=language&locale=en&theme=dark");
  const pane = page.locator('[data-slot="settings-content"]');
  const categories = page.getByRole("navigation", { name: "Settings categories" });
  const header = pane.locator('[data-slot="settings-page-header"]:visible');
  const measure = () => header.evaluate((element) => {
    const content = element.closest("main");
    const area = content.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    return { left: bounds.left - area.left, right: area.left + content.clientWidth - bounds.right, width: bounds.width };
  });

  for (const name of ["Service connections", "Storage", "Reading", "Keyboard shortcuts", "About", "General"]) {
    await categories.getByRole("link", { name, exact: true }).press("Enter");
    await expect(header.getByRole("heading", { name })).toBeFocused();
    const { left, right } = await measure();
    expect(right).toBeCloseTo(left, 0);
    expect(left).toBeGreaterThan(48);
    if (name === "About") {
      const issues = await pane.getByRole("link", { name: /issue tracker/ }).boundingBox();
      const diagnostics = await pane.getByRole("button", { name: "Export diagnostics" }).boundingBox();
      const heading = await header.boundingBox();
      expect(diagnostics.y).toBeGreaterThan(issues.y + issues.height);
      expect(issues.x + issues.width).toBeCloseTo(heading.x + heading.width, 0);
    }
  }

  const wide = await measure();
  await page.setViewportSize({ width: 1800, height: 900 });
  const extraWide = await measure();
  expect(extraWide.width).toBeCloseTo(wide.width, 0);
  expect(extraWide.left).toBeGreaterThan(wide.left);
  expect(extraWide.left).toBeCloseTo(extraWide.right, 0);

  const language = pane.getByRole("combobox", { name: "Interface language" });
  await expect(language).toHaveAttribute("aria-describedby", "settings-language-description");
  const source = pane.getByRole("combobox", { name: "Download strategy" });
  await expect(source).toHaveCount(0);
  const languageBox = await language.boundingBox();
  await categories.getByRole("link", { name: "Storage" }).click();
  const sourceBox = await source.boundingBox();
  expect(sourceBox.x).toBeCloseTo(languageBox.x, 0);
  expect(sourceBox.width).toBe(languageBox.width);
  await categories.getByRole("link", { name: "General" }).click();
  const layout = () => language.evaluate((el) => {
    const field = el.closest("fieldset");
    return getComputedStyle(field).flexDirection;
  });
  await expect.poll(layout).toBe("row");
  await page.setViewportSize({ width: 620, height: 680 });
  await expect.poll(layout).toBe("column");
  const narrow = await measure();
  expect(narrow.left).toBeLessThan(wide.left);
  expect(narrow.left).toBeCloseTo(narrow.right, 0);
  expect(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await header.getByRole("heading").press("Tab");
  await expect(pane.getByRole("button", { name: "Run setup again" })).toBeFocused();
});

test("settings sidebar resizes with pointer and keyboard and adapts to the available width", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.goto("/settings?fixture=desktop&section=about&locale=en&theme=dark");
  const layout = page.locator('[data-slot="settings-layout"]');
  const sidebar = layout.locator('[data-slot="settings-navigation"]');
  const pane = layout.getByRole("main");
  const splitter = layout.getByRole("separator", { name: "Resize settings sidebar" });

  await expect(splitter).toHaveAttribute("aria-valuenow", "224");
  expect(await splitter.getAttribute("aria-controls")).toBe(await sidebar.getAttribute("id"));
  const sidebarColor = await sidebar.evaluate((element) => getComputedStyle(element).backgroundColor);
  const contentColor = await layout.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(sidebarColor).not.toBe(contentColor);

  const edge = await splitter.boundingBox();
  const x = edge.x + edge.width / 2;
  await page.mouse.move(x, edge.y + 80);
  await page.mouse.down();
  await page.mouse.move(x + 96, edge.y + 80, { steps: 4 });
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("aria-valuenow", "320");
  expect((await sidebar.boundingBox()).width).toBe(320);

  await splitter.press("Home");
  await expect(splitter).toHaveAttribute("aria-valuenow", "160");
  await splitter.press("End");
  await expect(splitter).toHaveAttribute("aria-valuenow", "360");
  await splitter.press("ArrowLeft");
  await expect(splitter).toHaveAttribute("aria-valuenow", "344");

  await sidebar.getByRole("link", { name: "Storage" }).click();
  await expect(splitter).toHaveAttribute("aria-valuenow", "344");
  await page.setViewportSize({ width: 620, height: 680 });
  await expect.poll(async () => Number(await splitter.getAttribute("aria-valuenow"))).toBeLessThan(344);
  expect((await pane.boundingBox()).width).toBeGreaterThanOrEqual(360);
  const endpoint = pane.getByRole("combobox", { name: "Download strategy" });
  await expect(endpoint).toBeEnabled();
  const header = pane.locator('[data-slot="settings-page-header"]:visible');
  const cleanHeight = (await header.boundingBox()).height;
  await endpoint.click();
  await page.getByRole("option", { name: /Specific mirror/ }).click();
  expect(await endpoint.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(header.getByRole("button", { name: "Save settings" })).toBeVisible();
  expect((await header.boundingBox()).height).toBe(cleanHeight);
  await header.getByRole("button", { name: "Discard changes" }).click();
  await sidebar.getByRole("link", { name: "General" }).click();
  await splitter.press("ArrowRight");
  await page.setViewportSize({ width: 520, height: 680 });
  await expect(splitter).toBeHidden();
  await expect(sidebar.getByRole("link", { name: "General" })).toBeFocused();
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(splitter).toHaveAttribute("aria-valuenow", "344");

  await page.getByRole("button", { name: "Exit settings" }).click();
  await expect(layout).toBeHidden();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(splitter).toHaveAttribute("aria-valuenow", "344");
});

test("diagnostics export sends the displayed preview after choosing a file", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 760, height: 680 } });
  await page.goto("/settings?fixture=desktop&section=about&locale=en&theme=dark");
  const openPreview = page.getByRole("button", { name: "Export diagnostics" });
  await expect(openPreview).toBeEnabled();

  const log = "taletwill.log.v2.0000020768.0000000001";
  const destination = "/tmp/fixture-diagnostics.zip";
  await page.evaluate(({ log, destination }) => {
    const internals = window.__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    window.fixture.diagnosticsExports = [];
    let saveCalls = 0;
    internals.invoke = async (command, args, options) => {
      switch (command) {
        case "diagnostics_inventory":
          return {
            previewId: "fixture-preview-id",
            files: [{ name: log, bytes: 25 }],
            summary: ["version: fixture"],
          };
        case "plugin:dialog|save":
          saveCalls += 1;
          return saveCalls === 1 ? null : destination;
        case "diagnostics_export":
          window.fixture.diagnosticsExports.push(args);
          return { path: destination, bytes: 125 };
        default:
          return invoke(command, args, options);
      }
    };
  }, { log, destination });

  await openPreview.click();
  await expect(page.getByText(log, { exact: true })).toBeVisible();
  const confirm = page.getByRole("button", { name: "Choose location and export" });
  await confirm.click();
  await expect(confirm).toBeEnabled();
  expect(await page.evaluate(() => window.fixture.diagnosticsExports)).toEqual([]);

  await confirm.click();
  await expect(page.getByText(`Exported to ${destination}.`, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.diagnosticsExports)).toEqual([
    { destination, previewId: "fixture-preview-id" },
  ]);
  await expect(openPreview).toBeVisible();
});

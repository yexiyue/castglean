import { openRightView } from "../chapter-task.mjs";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

test("model-settings-navigation", async ({ flowBrowser: browser }) => {
try {
  for (const activation of ["mouse", "Enter", "Space"]) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
    await page.goto("/project/fixture-project?fixture=desktop");
    await openRightView(page, "assistant");
    const label = "下次请求使用的模型";
    const trigger = page.getByRole("combobox", { name: label });
    if (activation === "mouse") await trigger.click();
    else { await trigger.focus(); await page.keyboard.press(activation); }
    const item = page.getByRole("button", { name: "服务连接", exact: true });
    await item.waitFor();
    await page.getByText("无可用模型，先在服务连接中配置。").waitFor();
    if (activation === "mouse") await item.click();
    else { await item.focus(); await page.keyboard.press(activation); }
    const dialog = page.locator('[data-slot="settings-layout"]');
    await dialog.waitFor();
    assert.equal(new URL(page.url()).pathname, "/settings");
    assert.equal(new URL(page.url()).searchParams.get("section"), "models");
    await dialog.getByRole("region", { name: "文本模型连接", exact: true }).waitFor();
    if (activation === "mouse") {
      await dialog.getByRole("link", { name: "语言", exact: true }).click();
      await expect(dialog.getByRole("heading", { name: "语言", exact: true })).toBeFocused();
    }
    await page.getByRole("button", { name: "退出设置", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction((name) => document.activeElement?.getAttribute("aria-label") === name, label);
    assert.equal(await page.getByRole("main", { name: "章节工作台" }).getAttribute("data-chapter-id"), "chapter-0");
    assert.equal(new URL(page.url()).searchParams.get("section") ?? "chapters", "chapters");
    if (activation === "mouse") {
      await page.getByRole("button", { name: "前进", exact: true }).click();
      await expect(dialog.getByRole("heading", { name: "语言", exact: true })).toBeFocused();
      await page.goBack();
      await expect(trigger).toBeFocused();
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await expect(dialog.getByRole("heading", { name: "语言", exact: true })).toBeFocused();
    }
    assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
    await page.close();
  }
  console.log("PASS model menu settings activation, chapter and focus restoration (mouse, Enter, Space)");
} finally { await browser.close(); }
});

test("direct settings exit replaces its entry and categories reset only the content pane", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 520 } });
  await page.goto("/settings?fixture=desktop&storageFixture=1&section=guide");
  const content = page.locator('[data-slot="settings-content"]');
  const categories = page.getByRole("navigation", { name: "设置分类" });
  const general = content.getByRole("heading", { name: "通用", exact: true });
  const storage = categories.getByRole("link", { name: "存储位置" });
  await expect(general).toBeFocused();
  await expect(categories.getByRole("link", { name: "使用指南" })).toHaveCount(0);
  await storage.press("Enter");
  const storageTitle = content.getByRole("heading", { name: "存储位置", exact: true });
  await expect(storageTitle).toBeFocused();
  await expect(storage).toHaveAttribute("aria-current", "page");
  const header = page.locator('[data-slot="settings-page-header"]:visible');
  const top = await header.evaluate((element) => element.getBoundingClientRect().top);
  const scrollTopEdge = await content.evaluate((element) => element.getBoundingClientRect().top);
  expect(top).toBeGreaterThan(scrollTopEdge);
  await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => header.evaluate((element) => element.getBoundingClientRect().top)).toBe(scrollTopEdge);
  await categories.getByRole("link", { name: "通用" }).click();
  await expect(general).toBeFocused();
  await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBe(0);
  await expect.poll(() => header.evaluate((element) => element.getBoundingClientRect().top)).toBe(top);
  const search = page.getByRole("searchbox", { name: "搜索设置分类" });
  await search.fill("存储");
  await storage.click();
  await expect(search).toHaveValue("");
  await expect(storage).toHaveAttribute("aria-current", "page");
  await categories.getByRole("link", { name: "通用" }).click();
  await page.getByRole("button", { name: "退出设置", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByRole("button", { name: "返回", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(general).toBeFocused();
});

test("leaving a connection editor closes its model dialog but keeps the draft", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage();
  await page.goto("/models?fixture=desktop&llmFixture=1");
  const gear = page.getByRole("button", { name: "设置", exact: true });
  await gear.click();
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("link", { name: "服务连接" }).click();
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await page.getByRole("radio", { name: "自定义连接" }).click();
  const name = page.getByLabel("连接名称", { exact: true });
  await name.fill("Draft");
  await page.getByLabel("服务地址").fill("http://localhost:1234/v1");
  await page.getByRole("button", { name: "获取模型列表" }).click();
  await page.getByRole("button", { name: "选择模型", exact: true }).click();
  const catalog = page.getByRole("dialog", { name: "选择模型" });
  await expect(catalog).toBeVisible();
  await page.goBack();
  await expect(catalog).toHaveCount(0);
  await expect(gear).toBeFocused();
  await gear.click();
  await expect(name).toHaveValue("Draft");
  await expect(catalog).toHaveCount(0);
});

test("return from Storage to the Model Center after changing language", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage();
  await page.goto("/models?fixture=desktop&storageFixture=1");
  await page.getByRole("button", { name: "存储设置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "存储位置", exact: true })).toBeFocused();
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("link", { name: "语言" }).click();
  await page.getByRole("combobox", { name: "界面语言" }).click();
  await page.getByRole("option", { name: "English" }).click();
  await page.getByRole("button", { name: "Exit settings", exact: true }).click();
  await expect(page.locator('[data-settings-opener="model-storage"]')).toBeFocused();
});

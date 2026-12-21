import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

// 两页共用一套资源列表骨架：工具栏、表格或卡片、底栏；窄宽度下收起次要列。
test("resource-layout", async ({ flowBrowser: browser }) => {
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto("http://localhost:1437/models?fixture=desktop&designAvailability=1");
  const modelNav = page.getByRole("link", { name: "模型中心", exact: true });
  await modelNav.waitFor();
  assert.equal(await modelNav.count(), 1);
  assert.equal(await modelNav.getAttribute("aria-current"), "page");
  const footer = page.locator('[data-slot="rail-footer"]');
  assert.equal(await footer.getByRole("button", { name: "设置", exact: true }).count(), 1);
  assert.ok((await footer.boundingBox()).y > 600, "settings stays at the rail bottom");
  // 导航项是纯图标按钮：名称由无障碍名称与悬停提示提供。
  assert.deepEqual(await modelNav.evaluate(el => { const style = getComputedStyle(el); return [style.height, style.paddingLeft, style.borderRadius]; }), ["36px", "0px", "10px"]);
  const voiceNav = page.getByRole("link", { name: "音色中心", exact: true });
  await voiceNav.focus(); await voiceNav.press("Space");
  assert.equal(new URL(page.url()).pathname, "/models");
  await voiceNav.press("Enter"); await page.waitForURL(url => url.pathname === "/voices");
  await page.goBack(); await page.getByRole("link", { name: "模型中心", exact: true }).waitFor();

  // 视图切换是两枚分段图标按钮：单击切换，当前视图带按下态，不再有下拉菜单。
  const tableView = page.getByRole("button", { name: "表格视图", exact: true });
  const cardsView = page.getByRole("button", { name: "卡片视图", exact: true });
  await tableView.waitFor();
  assert.equal(await tableView.getAttribute("aria-pressed"), "true", "table is the default view");
  assert.equal(await page.locator('[data-slot="list-page"]').count(), 1);
  assert.equal(await page.locator('[data-slot="list-toolbar"]').count(), 1);
  assert.equal(await page.locator('[data-slot="list-pagination"]').count(), 1, "the footer is present on a single page");

  // 表格视图：描边容器内的真实 table，粘性表头，数量列右对齐。
  const table = page.locator('[data-slot="list-table"]');
  const visibleHeaders = async () => table.locator("thead th").evaluateAll((cells) =>
    cells.filter((cell) => getComputedStyle(cell).display !== "none").map((cell) => cell.textContent.trim()));
  assert.equal(await table.getByRole("table").count(), 1);
  assert.deepEqual(await visibleHeaders(), ["模型名称", "能力", "音色", "资源状态", "详情"]);
  assert.equal(await table.locator("thead th").first().evaluate((cell) => getComputedStyle(cell).position), "sticky");
  assert.equal(await table.locator("thead th").nth(2).evaluate((cell) => getComputedStyle(cell).textAlign), "right");
  assert.equal(await table.locator("thead th").first().evaluate((cell) => getComputedStyle(cell).textAlign), "left");
  assert.equal(await table.locator("tbody tr").first().locator("td").count(), 5);

  // 整行可点：点行的非控件区域打开详情；行内按钮自己响应。
  await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
  const kokoroRow = page.getByRole("row").filter({ has: page.getByRole("button", { name: "Kokoro", exact: true }) });
  await kokoroRow.getByRole("cell", { name: "预置音色", exact: true }).click();
  const detail = page.getByRole("dialog"); await detail.waitFor();
  assert.equal(await detail.evaluate(element => getComputedStyle(element).padding), "0px");
  await page.keyboard.press("Escape"); await detail.waitFor({ state: "hidden" });

  // 卡片视图：自适应网格，整卡是一个以名称命名的按钮。
  await cardsView.click();
  const cards = page.locator('[data-slot="list-cards"]');
  await cards.waitFor();
  assert.equal(await cardsView.getAttribute("aria-pressed"), "true");
  assert.equal(await table.count(), 0);
  const tracks = async () => cards.locator("ul").evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
  assert.ok(await tracks() >= 3, "wide windows show several card columns");
  assert.equal(await page.locator('[data-slot="list-card-open"]').count(), await cards.locator('[data-slot="list-card"]').count());

  await page.getByRole("tab", { name: "音色设计" }).click();
  await page.getByRole("button", { name: /Qwen Voice Design/ }).waitFor();
  assert.equal(await cards.count(), 1, "the view choice carries over to the other category");
  await tableView.click();
  assert.deepEqual(await visibleHeaders(), ["引擎", "设备", "资源状态", "详情"]);
  assert.equal(await table.locator("tbody tr").first().locator("td").count(), 4);

  await page.setViewportSize({ width: 520, height: 680 });
  assert.deepEqual(await visibleHeaders(), ["引擎", "资源状态", "详情"], "secondary columns collapse when the list is narrow");
  assert.equal(await table.locator("tbody tr").first().locator("td").count(), 4, "collapsed columns stay in the row for assistive order");
  await page.getByRole("tab", { name: "语音合成" }).click();
  await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
  assert.deepEqual(await visibleHeaders(), ["模型名称", "资源状态", "详情"]);
  await cardsView.click();
  assert.equal(await tracks(), 1, "cards stack into one column when the list is narrow");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal overflow at 520");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("http://localhost:1437/voices?fixture=desktop&manyPresetVoices=1");
  await page.getByRole("searchbox", { name: "搜索预置音色" }).fill("公开音色 149");
  assert.equal(await page.locator('[data-slot="list-page"]').count(), 1, "the voice page uses the same list frame");
  assert.equal(await page.locator('[data-slot="list-pagination"]').count(), 1);
  assert.equal(await page.getByRole("navigation", { name: "预置音色列表的分页导航" }).count(), 0, "a filtered single page hides the pager");
  await page.getByRole("button", { name: /^打开音色「公开音色 149 很长的名称/ }).click();
  const voiceDetail = page.locator('[data-slot="voice-inspector"]');
  const voiceTitle = voiceDetail.getByRole("heading", { name: /公开音色 149 很长的名称/ });
  await voiceTitle.waitFor();
  assert.equal(await voiceDetail.getByRole("combobox", { name: "模型", exact: true }).count(), 0);
  assert.equal(await voiceDetail.getByRole("textbox", { name: "试听文本" }).isVisible(), true);
  assert.equal(await voiceDetail.getByText("很长的模型名称用于区分不同来源和确认可访问名称", { exact: true }).count(), 1);
  for (const node of [voiceTitle, voiceDetail.locator('[data-slot="preset-source"]').getByText("很长的模型名称用于区分不同来源和确认可访问名称", { exact: true })]) {
    assert.equal(await node.evaluate(el => getComputedStyle(el).textOverflow), "clip");
    assert.equal(await node.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  }
  console.log("PASS resource lists share one frame, with secondary columns collapsing when narrow");
} finally {
  await browser.close();
}
});

for (const theme of ["light", "dark"]) {
  test(`view buttons keep their outline icons when selected (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.goto(`/models?fixture=desktop&theme=${theme}`);
    const view = page.getByRole("group", { name: "视图", exact: true });
    const table = view.getByRole("button", { name: "表格视图" });
    const cards = view.getByRole("button", { name: "卡片视图" });
    const tableIcon = table.locator("svg");
    const cardsIcon = cards.locator("svg");
    await expect(table).toHaveAttribute("aria-pressed", "true");
    await expect(cards).toHaveAttribute("aria-pressed", "false");
    const tableGlyph = await tableIcon.innerHTML();
    const cardsGlyph = await cardsIcon.innerHTML();
    await view.screenshot({ path: testInfo.outputPath("view-table.png"), animations: "disabled" });

    await cards.focus();
    await cards.press("Space");
    await expect(cards).toBeFocused();
    await expect(cards).toHaveAttribute("aria-pressed", "true");
    await expect(table).toHaveAttribute("aria-pressed", "false");
    await page.mouse.move(130, 52);
    const selection = view.locator('[data-slot="toggle-group-selection"]');
    await expect(selection).toBeVisible();
    await expect(selection).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(await tableIcon.innerHTML()).toBe(tableGlyph);
    expect(await cardsIcon.innerHTML()).toBe(cardsGlyph);
    await view.screenshot({ path: testInfo.outputPath("view-cards.png"), animations: "disabled" });

    await table.click();
    await expect(table).toHaveAttribute("aria-pressed", "true");
    await expect(cards).toHaveAttribute("aria-pressed", "false");
  });
}

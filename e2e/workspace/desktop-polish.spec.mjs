import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "../managed-browser.mjs";

// Run against tests/helpers/serve-fixtures.mjs. All desktop data is synthetic.
const output = "src-tauri/target/workbench-acceptance";

test.beforeAll(() => mkdir(output, { recursive: true }));

function desktopFixture(browser) {
  const errors = [];
  const unexpected = [];
  async function open(path, { mode = "desktop", locale = "zh", theme = "light" } = {}) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    const url = new URL(path, "http://localhost:1437");
    url.searchParams.set("fixture", mode);
    url.searchParams.set("locale", locale);
    url.searchParams.set("theme", theme);
    await page.goto(url.href);
    await page.locator("main:visible").first().waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("main")].some(
        (el) => el.getClientRects().length && el.textContent.trim().length > 0,
      ),
    );
    return page;
  }
  async function finish(page) {
    unexpected.push(...await page.evaluate(() => window.fixture?.unexpected || []));
    await page.close();
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
  }
  return { open, finish };
}

async function clearSearch(page, name) {
  const input = page.getByRole("searchbox", { name, exact: true });
  await input.fill("NO-MATCH-XYZ");
  await page.getByRole("button", { name: "清除搜索", exact: true }).first().waitFor();
  await input.press("Escape");
  assert.equal(await input.inputValue(), "");
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  await input.fill("another");
  await page.getByRole("button", { name: "清除搜索", exact: true }).first().click();
  assert.equal(await input.inputValue(), "");
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
}
test("desktop-polish interactions", async ({ flowBrowser: browser }) => {
  const { open, finish } = desktopFixture(browser);
try {
  let page = await open("/?onboardingCompleted=1");
  const homeMain = page.getByRole("main", { name: "书架", exact: true });
  assert.equal(await page.getByRole("searchbox", { name: "搜索工程", exact: true }).count(), 0);
  await homeMain.getByRole("link", { name: "山海之间 12 章", exact: true }).waitFor();
  const shelfImport = page.locator('[data-slot="page-heading"]').getByRole("button", { name: "导入小说", exact: true });
  await shelfImport.waitFor();
  // 书架页头不再显示已打开工程切换，网格里也没有导入卡片。
  assert.equal(await page.getByRole("button", { name: "已打开的工程", exact: true }).count(), 0);
  assert.equal(await homeMain.getByRole("region", { name: "工程", exact: true }).getByRole("button", { name: "导入小说", exact: true }).count(), 0);
  assert.equal(await page.getByText("示例工程", { exact: true }).count(), 0);
  await finish(page);
  page = await open("/?manyProjects=1&onboardingCompleted=1");
  await page.getByRole("button", { name: "全局搜索", exact: true }).click();
  await page.getByRole("combobox", { name: "全局搜索" }).fill("远山淡影");
  await page.getByRole("option", { name: /远山淡影/ }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "山海之间 3 章", exact: true }).waitFor();
  await page.getByRole("link", { name: "远山淡影 38 章", exact: true }).waitFor();
  await finish(page);
  page = await open("/?empty=1");
  const guide = page.getByRole("main", { name: "初始设置" });
  await guide.getByRole("navigation", { name: "引导步骤" }).getByRole("button", { name: /开始使用/ }).click();
  await guide.getByRole("button", { name: "导入第一本小说", exact: true }).waitFor();
  await guide.getByRole("button", { name: "创建自己的声音", exact: true }).waitFor();
  await guide.getByRole("button", { name: "获取官方音色", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "start_voice_recording")), false);
  await finish(page);
  page = await open("/?empty=1&onboardingCompleted=1");
  await page.getByText("还没有工程", { exact: true }).waitFor();
  await page.getByText("拖入 TXT，或从右上角导入小说。书籍保存在本机。", { exact: true }).waitFor();
  // 没有工程时不渲染空网格；导入入口只在页头。
  assert.equal(await page.getByRole("region", { name: "工程", exact: true }).count(), 0);
  await page.locator('[data-slot="page-heading"]').getByRole("button", { name: "导入小说", exact: true }).waitFor();
  await finish(page);
  page = await open("/models");
  await clearSearch(page, "搜索模型");
  await page.getByRole("button", { name: "Kokoro", exact: true }).first().click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await finish(page);
  page = await open("/voices");
  await clearSearch(page, "搜索预置音色");
  await page.getByRole("button", { name: /^打开音色「Heart」/ }).click();
  await page.locator('[data-slot="voice-inspector"]').waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "音色库", exact: true }).click();
  await clearSearch(page, "搜索音色库");
  assert.equal(await page.getByText(/已选择 0/).count(), 0);
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.getByRole("button", { name: "全选", exact: true }).click();
  await page.getByText("已选择 1 个音色", { exact: true }).waitFor();
  await page.getByRole("button", { name: "取消全选", exact: true }).click();
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.getByRole("button", { name: "查看音色「山风」", exact: true }).click();
  await page.locator('[data-slot="voice-inspector"]').waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "导入音色包", exact: true }).first().click();
  await page.getByRole("dialog").waitFor();
  await finish(page);
  page = await open("/voices?library=library&empty=1");
  await page.getByText("音色库还是空的", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "选择", exact: true }).count(), 0);
  await finish(page);
  page = await open("/voices/new");
  await page.getByRole("textbox", { name: "音色名称", exact: true }).fill("保留草稿");
  await page.getByRole("textbox", { name: "声音描述", exact: true }).fill("温柔的讲述声音");
  assert.equal(await page.getByRole("radiogroup", { name: "计算设备", exact: true }).isVisible(), false);
  await page.getByText("高级选项", { exact: true }).click();
  const seed = page.getByRole("textbox", { name: "随机种子（可选）", exact: true });
  await seed.fill("-1"); await page.getByRole("alert").filter({ hasText: "随机种子请输入" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "生成音色候选", exact: true, includeHidden: true }).isDisabled(), true);
  await seed.fill("42");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("tab", { name: "音色克隆", exact: true }).click();
  await page.getByRole("button", { name: "先填写文字", exact: true }).click();
  await page.getByRole("textbox", { name: "准确转写", exact: true }).fill("山风穿过松林");
  await page.getByRole("tab", { name: "文字设计", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "声音描述", exact: true }).inputValue(), "温柔的讲述声音");
  await page.locator('a[href="/models"]').first().click();
  await page.locator('a[href="/voices"]').first().click();
  await page.getByRole("link", { name: "创建音色", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "音色名称", exact: true }).inputValue(), "保留草稿");
  await page.getByRole("tab", { name: "音色克隆", exact: true }).click();
  assert.equal(await page.getByRole("textbox", { name: "准确转写", exact: true }).inputValue(), "山风穿过松林");
  await page.screenshot({ path: `${output}/desktop-voice-recording.png`, animations: "disabled" });
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => /start_voice_job|create_voice_reference_candidate|delete_library_voice|prepare_model/.test(c.command))), false);
  await finish(page);
  page = await open("/settings?section=general");
  const settings = page.locator('[data-slot="settings-page"]');
  await settings.waitFor();
  assert.equal(await page.getByRole("searchbox", { name: "搜索设置分类" }).count(), 0);
  await page.getByRole("button", { name: "退出设置", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  await finish(page);
  console.log("PASS searches, detail overlays, batch selection, creation drafts, validation and settings Escape");
} finally { await browser.close(); }
});

const screens = [
  "/", "/import", "/models", "/voices", "/voices/new", "/project/sample",
  "/project/sample?section=characters", "/project/sample?section=results",
  ...["general", "models", "storage", "language", "shortcuts", "guide", "about"].map(
    (section) => `/settings?section=${section}`,
  ),
  "/missing",
];
const screenshots = [
  "/", "/import", "/models", "/voices", "/voices/new",
  "/project/sample?section=characters", "/settings?section=general",
  "/settings?section=storage",
];

test.describe("desktop-polish layout", () => {
  test.describe.configure({ mode: "parallel" });
  for (const mode of ["browser", "desktop"]) {
    for (const locale of ["zh", "en"]) {
      for (const theme of ["light", "dark"]) {
        test(`${mode} ${locale} ${theme} at 1024×680`, async ({ flowBrowser: browser }) => {
          const { open, finish } = desktopFixture(browser);
          for (const path of screens) {
            await test.step(path, async () => {
              const page = await open(path, { mode, locale, theme });
              if (path.startsWith("/settings")) {
                await page.locator('[data-slot="settings-page"]').waitFor();
              }
              await page.evaluate(() => document.fonts.ready);
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${path} overflows`);
              assert.equal(await page.getByText("Something went wrong", { exact: false }).count(), 0);
              if (mode === "desktop" && locale === "zh" && theme === "light" && screenshots.includes(path)) {
                await page.screenshot({ path: `${output}/desktop-${path.replace(/[^a-z]+/g, "-") || "home"}.png`, animations: "disabled" });
              }
              await finish(page);
            });
          }
        });
      }
    }
  }
});

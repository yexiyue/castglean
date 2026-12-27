import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("design-form", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
page.setDefaultTimeout(20000);
try {
  await page.goto("http://localhost:1437/voices/new?fixture=desktop&voiceAudition=1");
  const checkActionWidth = async (label) => {
    const button = page.getByRole("button", { name: label, exact: true });
    assert.ok(await button.evaluate(node => node.offsetWidth < node.closest("section").clientWidth / 2), label);
  };
  await checkActionWidth("生成音色候选");
  const name = page.getByLabel("音色名称");
  const description = page.getByLabel("声音描述");
  await page.getByRole("button", { name: "生成音色候选" }).click();
  await page.getByText("请输入名称，最多 256 字节。").waitFor();
  await page.waitForFunction(element => element === document.activeElement, await name.elementHandle());
  await name.fill("测".repeat(86));
  await page.getByRole("button", { name: "生成音色候选" }).click();
  await page.getByText("请输入名称，最多 256 字节。").waitFor();
  await name.fill("山风");
  await page.getByRole("button", { name: "生成音色候选" }).click();
  await page.getByText("请输入符合引擎限制的声音描述。").waitFor();
  await page.waitForFunction(element => element === document.activeElement, await description.elementHandle());
  await description.fill("柔和的声音");
  const trait = page.getByRole("button", { name: "语速舒缓" });
  await trait.click();
  assert.equal(await description.inputValue(), "柔和的声音，语速舒缓");
  assert.equal(await trait.isDisabled(), true);
  await description.fill("柔和的声音");
  await page.getByRole("button", { name: "高级选项" }).click();
  const seed = page.getByLabel("随机种子（可选）");
  await seed.fill("4294967296");
  assert.equal(await seed.getAttribute("aria-invalid"), "true");
  await page.getByText("随机种子请输入 0 到 4294967295 之间的整数。", { exact: true }).first().waitFor();
  await seed.fill("0");
  assert.equal(await seed.getAttribute("aria-invalid"), "false");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "音色克隆" }).click();
  assert.equal(await name.inputValue(), "");
  assert.equal(await description.count(), 0);
  await name.fill("参考声音");
  await checkActionWidth("选择参考音频");
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await checkActionWidth("继续试听与保存");
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
  await page.getByRole("button", { name: "继续试听与保存" }).click();
  await page.getByText("请输入准确转写，最多 16384 字节。").waitFor();
  await page.waitForFunction(element => element === document.activeElement, await page.getByLabel("准确转写").elementHandle());
  await page.getByLabel("准确转写").fill("公开参考文字");
  await page.getByRole("tab", { name: "文字设计" }).click();
  assert.equal(await description.inputValue(), "柔和的声音");
  await page.locator('[data-slot="page-heading"]').getByRole("link", { name: "音色中心" }).click();
  await page.getByRole("link", { name: "创建音色", exact: true }).click();
  assert.equal(await page.getByLabel("声音描述").inputValue(), "柔和的声音");
  await page.getByRole("tab", { name: "音色克隆" }).click();
  assert.equal(await page.getByLabel("准确转写").inputValue(), "公开参考文字");
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => ["start_voice_job", "create_voice_reference_candidate"].includes(call.command)).length), 0);
  await page.getByRole("tab", { name: "文字设计" }).click();
  await page.getByRole("button", { name: "生成音色候选" }).click();
  await page.waitForFunction(() => window.fixture.calls.some(call => call.command === "start_voice_job"));
  const request = await page.evaluate(() => window.fixture.calls.find(call => call.command === "start_voice_job").args.request);
  assert.equal(request.kind, "design");
  assert.equal(request.name, "山风");
  assert.equal(request.description, "柔和的声音");
  assert.equal(request.seed, 0);
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent.includes("生成音色候选") && !button.disabled));
  assert.equal(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  await page.getByRole("button", { name: "重置创建草稿" }).click();
  assert.equal(await page.getByLabel("音色名称").inputValue(), "");
  // Resetting design leaves the independent, unsaved recording protected.
  assert.equal(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
  await page.getByRole("tab", { name: "音色克隆" }).click();
  assert.equal(await page.getByLabel("准确转写").inputValue(), "公开参考文字");
  await page.getByRole("button", {name:"重置创建草稿"}).click();
  await page.getByRole("button",{name:"选择参考音频"}).waitFor();
  assert.equal(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), false);
  console.log("PASS creation validation, focus and mode drafts");
} finally { await browser.close(); }
});

test("right-column-scroll", async ({ flowBrowser: browser }) => {
const page = await browser.newPage({ viewport: { width: 1280, height: 680 } });
page.setDefaultTimeout(20000);
try {
  await page.goto("http://localhost:1437/voices/new?fixture=desktop&voiceAudition=1&designCandidate=1");
  for (const name of ["候选一", "候选二", "候选三"]) {
    await page.getByLabel("音色名称").fill(name);
    await page.getByLabel("声音描述").fill("温和沉稳的声音");
    await page.getByRole("button", { name: "生成音色候选" }).click();
    await page.getByRole("article", { name }).waitFor();
  }
  const metrics = await page.evaluate(() => {
    const right = document.querySelectorAll("section")[1];
    const before = right.scrollTop;
    right.scrollTop = right.scrollHeight;
    const after = right.scrollTop;
    const lastSave = [...right.querySelectorAll("button")]
      .filter((button) => button.textContent?.includes("保存到音色库"))
      .at(-1);
    const rightRect = right.getBoundingClientRect();
    const btnRect = lastSave?.getBoundingClientRect();
    return {
      clientHeight: right.clientHeight,
      scrollHeight: right.scrollHeight,
      before,
      after,
      btnVisibleInsideRight: !!btnRect && btnRect.bottom <= rightRect.bottom + 1,
    };
  });
  assert.ok(metrics.scrollHeight > metrics.clientHeight, `expected overflow: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.after > metrics.before, `expected scrollable right column: ${JSON.stringify(metrics)}`);
  assert.equal(metrics.btnVisibleInsideRight, true, `expected bottom save button visible: ${JSON.stringify(metrics)}`);
} finally { await browser.close(); }
});

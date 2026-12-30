import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

async function openFromVoiceCenter(page, name) {
  await page.locator('[data-slot="page-heading"]').getByRole("link", { name: "音色中心", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/voices");
  await page.getByRole("link", { name, exact: true }).click();
  const path = name === "文字设计" ? "/voices/design" : "/voices/clone";
  await page.waitForURL(url => url.pathname === path && url.searchParams.get("entry") === "library");
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
}

test("design-form", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
page.setDefaultTimeout(20000);
try {
  await page.goto("/voices/design?fixture=desktop&voiceAudition=1&asrMissing");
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
  await openFromVoiceCenter(page, "音色克隆");
  const transcript = page.getByRole("textbox", { name: "逐字稿", exact: true });
  const save = page.getByRole("button", { name: "保存到音色库", exact: true });
  const reviewed = page.getByRole("checkbox", { name: "我已核对逐字稿与录音一致" });
  const columns = page.locator('[data-slot="voice-creation-columns"]');
  await expect(transcript).toHaveCount(0);
  await expect(columns).toHaveCount(0);
  await checkActionWidth("导入音频");
  await checkActionWidth("听声克隆");
  await page.getByRole("button", { name: "导入音频", exact: true }).click();
  await expect(name).not.toHaveValue("山风");
  await expect(description).not.toHaveValue("柔和的声音");
  await name.fill("参考声音");
  await description.fill("温和沉稳的旁白");
  await page.getByRole("checkbox", { name: "我有权使用这段录音克隆声音" }).check();
  await expect(reviewed).toBeDisabled();
  await expect(save).toBeDisabled();
  await transcript.fill("测".repeat(5462));
  await expect(page.getByRole("alert").filter({ hasText: "16384" })).toBeVisible();
  await expect(save).toBeDisabled();
  await transcript.fill("公开参考文字");
  await expect(save).toBeDisabled();
  await reviewed.check();
  await expect(save).toBeEnabled();
  await name.fill("测".repeat(86));
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();
  await name.fill("参考声音");
  await expect(save).toBeEnabled();
  await openFromVoiceCenter(page, "文字设计");
  assert.equal(await description.inputValue(), "柔和的声音");
  await openFromVoiceCenter(page, "文字设计");
  assert.equal(await page.getByLabel("声音描述").inputValue(), "柔和的声音");
  await openFromVoiceCenter(page, "音色克隆");
  await expect(transcript).toHaveValue("公开参考文字");
  await expect(name).toHaveValue("参考声音");
  await expect(description).toHaveValue("温和沉稳的旁白");
  await expect(save).toBeEnabled();
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => ["start_voice_job", "create_voice_reference_candidate", "save_voice_candidate"].includes(call.command)).length), 0);
  await openFromVoiceCenter(page, "文字设计");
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
  await openFromVoiceCenter(page, "音色克隆");
  await expect(transcript).toHaveValue("公开参考文字");
  await expect(name).toHaveValue("参考声音");
  await expect(description).toHaveValue("温和沉稳的旁白");
  await expect(save).toBeEnabled();
  await page.getByRole("button", { name: "放弃本次创建", exact: true }).click();
  await page.getByRole("button", { name: "确认清除草稿" }).click();
  await expect(transcript).toHaveCount(0);
  await expect(columns).toHaveCount(0);
  await expect(page.getByRole("button", { name: "导入音频", exact: true })).toBeEnabled();
  assert.equal(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), false);
  console.log("PASS creation validation, focus and independent design and clone drafts");
} finally { await browser.close(); }
});

test("right-column-scroll", async ({ flowBrowser: browser }) => {
const page = await browser.newPage({ viewport: { width: 1280, height: 680 } });
page.setDefaultTimeout(20000);
try {
  await page.goto("/voices/design?fixture=desktop&voiceAudition=1&designCandidate=1");
  for (const name of ["候选一", "候选二", "候选三"]) {
    await page.getByLabel("音色名称").fill(name);
    await page.getByLabel("声音描述").fill("温和沉稳的声音");
    await page.getByRole("button", { name: "生成音色候选" }).click();
    await page.getByRole("article", { name }).waitFor();
  }
  const metrics = await page.locator('[data-slot="voice-creation-columns"] > section').nth(1).evaluate(right => {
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

test("the two creation pages keep history and return to the original library", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage();
  await page.goto("/voices?fixture=desktop&library=library");
  const library = page.getByRole("tab", { name: "音色库", exact: true });
  await expect(library).toHaveAttribute("aria-selected", "true");
  await page.getByRole("link", { name: "文字设计" }).click();
  const name = page.getByLabel("音色名称");
  await name.fill("保留这个草稿");
  await openFromVoiceCenter(page, "音色克隆");
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "导入音频", exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="voice-creation-columns"]')).toHaveCount(0);
  await page.goBack();
  await expect(library).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(page).toHaveURL(/\/voices\/design(?:[?#]|$)/);
  await expect(name).toHaveValue("保留这个草稿");
  await page.goForward();
  await expect(library).toHaveAttribute("aria-selected", "true");
  await page.close();
});

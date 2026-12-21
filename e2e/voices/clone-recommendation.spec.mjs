import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

async function openLibrary(browser, extra) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto("/voices?fixture=desktop&library=library&personal=1&auditionForm=1&voiceAudition=1&" + extra);
  await page.getByRole("button", { name: "查看音色「山风」" }).click();
  const panel = page.locator('[data-slot="voice-inspector"]');
  const model = panel.getByRole("combobox", { name: "模型", exact: true });
  const submit = panel.getByRole("button", { name: "生成试听" });
  return { page, model, submit };
}

test("library audition uses the host choice even when it is second", async ({ flowBrowser }) => {
  const { page, model, submit } = await openLibrary(flowBrowser, "preferSecond=1");
  await expect(model).toHaveValue("kokoro/other");
  const args = await page.evaluate(() =>
    window.fixture.calls.find((call) => call.command === "recommend_clone_model").args,
  );
  expect(args).toEqual({ duration: 1 });
  await submit.click();
  await page.waitForFunction(() => window.fixture.auditionStarts === 1);
  expect(await page.evaluate(() =>
    window.fixture.calls.find((call) => call.command === "start_voice_job").args.request,
  )).toMatchObject({ backend: "kokoro", model: "other", voice: { kind: "library", id: "fixture-voice" } });
});

test("a late default cannot replace a manual model", async ({ flowBrowser }) => {
  const { page, model, submit } = await openLibrary(flowBrowser, "preferSecond=1&delayedClone=1");
  await page.waitForFunction(() => typeof window.fixture.releaseCloneRecommendation === "function");
  await expect(submit).toBeDisabled();
  await model.selectOption("kokoro/kokoro");
  await page.evaluate(() => window.fixture.releaseCloneRecommendation());
  await expect(model).toHaveValue("kokoro/kokoro");
  await expect(submit).toBeEnabled();
  await submit.click();
  await page.waitForFunction(() => window.fixture.auditionStarts === 1);
  expect(await page.evaluate(() =>
    window.fixture.calls.find((call) => call.command === "start_voice_job").args.request.model,
  )).toBe("kokoro");
});

for (const reason of ["cloneUnavailable", "cloneReadError"]) {
  test("no silent registry fallback on " + reason, async ({ flowBrowser }) => {
    const { page, model, submit } = await openLibrary(flowBrowser, reason + "=1");
    await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "recommend_clone_model"));
    await expect(page.getByText(reason === "cloneReadError"
      ? "无法推荐试听模型，请手动选择。"
      : "暂无合适的默认模型，请手动选择。")).toBeVisible();
    await expect(page.getByText("模型目录读取失败。")).toHaveCount(0);
    await expect(model).toHaveValue("");
    await expect(submit).toBeDisabled();
    await model.selectOption("kokoro/other");
    await expect(model).toHaveValue("kokoro/other");
    await expect(submit).toBeEnabled();
    await expect(page.getByText(/请手动选择。/)).toHaveCount(0);
    expect(await page.evaluate(() => window.fixture.auditionStarts)).toBe(0);
  });
}

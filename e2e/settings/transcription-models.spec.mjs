import { expect, test } from "@playwright/test";

const speech = "/settings?fixture=desktop&section=speech&speechCandidates=1";
const selector = (page) => page.getByRole("combobox", { name: "语音转写模型" });
const argsFor = (page, command) =>
  page.evaluate((command) => window.fixture.calls
    .filter((call) => call.command === command)
    .map((call) => call.args), command);

for (const [flags, name] of [
  ["asrReady", "Qwen3-ASR"],
  ["senseVoiceReady", "SenseVoiceSmall"],
  ["asrReady&senseVoiceReady", "Qwen3-ASR"],
]) {
  test(`setup reuses one ready transcription model (${flags})`, async ({ page }) => {
    await page.goto(`/?fixture=desktop&empty=1&${flags}`);
    const nav = page.getByRole("navigation", { name: "引导步骤" });
    await nav.getByRole("button", { name: /本地模型/ }).click();
    const rows = page.getByRole("main").last().getByRole("listitem")
      .filter({ hasText: /SenseVoiceSmall|Qwen3-ASR/ });
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(name);
    await expect(rows).toContainText("已就绪");
    await expect(rows.getByRole("button", { name: /下载/ })).toHaveCount(0);
    await nav.getByRole("button", { name: /开始使用/ }).click();
    await expect(page.getByText(/辅助资源已就绪 1 \/ 1 项/)).toBeVisible();
    expect(await argsFor(page, "model_preparation_plan")).toEqual([]);
    expect(await argsFor(page, "prepare_model")).toEqual([]);
  });
}

test("Qwen can be prepared separately when SenseVoice is ready", async ({ page }) => {
  await page.goto("/models?fixture=desktop&senseVoiceReady&model=asr%2Fqwen3-asr-0.6b");
  const details = page.getByRole("dialog", { name: "Qwen3-ASR" });
  await expect(details).toContainText("1.58 GB");
  await details.getByRole("button", { name: "准备模型" }).click();
  await expect(page.getByRole("dialog", { name: "准备模型资源" })).toContainText("1.58 GB");
  expect(await argsFor(page, "prepare_model")).toEqual([]);
});

test("analysis catalog manages both transcription models independently", async ({ page }) => {
  await page.goto("/models?fixture=desktop&asrReady");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByRole("tab", { name: "分析模型" }).click();
  await page.getByRole("searchbox", { name: "搜索模型" }).fill("语音转写");
  await expect(button("Qwen3-ASR")).toBeVisible();
  await button("SenseVoiceSmall").click();
  const details = page.getByRole("dialog", { name: "SenseVoiceSmall", exact: true });
  await expect(details).toContainText("240 MB");
  await expect(details).toContainText("准确性");
  await expect(details).toContainText("FunAudioLLM / FunASR, Alibaba Group");
  await expect(details).toContainText("FunASR Model License v1.1");
  await details.getByRole("button", { name: "准备模型" }).click();
  const plan = page.getByRole("dialog", { name: "准备模型资源" });
  await expect(plan).toContainText("240 MB");
  expect(await argsFor(page, "prepare_model")).toEqual([]);
  await plan.getByRole("button", { name: "开始准备" }).click();
  await details.getByRole("button", { name: "验证可用性" }).click();
  const model = { backend: "asr", model: "sensevoice-small-int8" };
  await expect.poll(() => argsFor(page, "verify_model")).toEqual([model]);
  expect(await argsFor(page, "prepare_model")).toEqual([
    { ...model, fingerprint: "plan-sensevoice-small-int8" },
  ]);
  await button("删除模型").click();
  await page.getByRole("checkbox").check();
  await button("确认删除").click();
  await expect(page.getByText(/已从 SenseVoiceSmall 删除/)).toBeVisible();
  expect(await argsFor(page, "remove_model")).toEqual([{ ...model, token: "plan-1" }]);
  await expect(details).toContainText("240 MB");
  await page.keyboard.press("Escape");
  await button("Qwen3-ASR").click();
  await expect(page.getByRole("dialog", { name: "Qwen3-ASR" })).toContainText("已就绪");
});

test("only two ready models expose the saved choice, without overwriting it on fallback", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 560 });
  const both = speech + "&asrReady&senseVoiceReady&theme=dark";
  await page.goto(both);
  const field = selector(page);
  await expect(field).toContainText("Qwen3-ASR");
  await expect(field).toContainText("准确性优先");
  await field.click();
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.getByRole("option", { name: /SenseVoiceSmall.*轻量快速/ }).click();
  await expect(field).toContainText("SenseVoiceSmall");
  expect((await argsFor(page, "transcription_preference")).filter((a) => a.preference !== null))
    .toEqual([{ preference: "sense_voice" }]);
  for (const flags of ["asrReady", "senseVoiceReady", "asrMissing"]) {
    await page.goto(speech + "&" + flags);
    await expect(page.getByRole("combobox", { name: "朗读语气分析方式" })).toBeEnabled();
    await expect(field).toHaveCount(0);
    const row = page.locator('[data-slot="transcription-models"]');
    if (flags === "asrMissing") {
      await expect(row).toContainText("Qwen3-ASR");
      await expect(row).toContainText("SenseVoiceSmall");
      const download = row.getByRole("button", { name: /下载/ });
      await expect(download).toHaveCount(2);
      await download.first().click();
      await page.getByRole("button", { name: "开始准备" }).click();
    }
    await expect(row).toContainText(flags === "asrReady" ? "Qwen3-ASR" : "SenseVoiceSmall");
    await expect(row).toContainText("已下载");
    await expect(row.getByRole("button", { name: /下载/ })).toHaveCount(0);
    expect(await argsFor(page, "transcription_preference")).toEqual([]);
  }
  await page.goto(both);
  await expect(field).toContainText("SenseVoiceSmall");
  await field.click();
  await page.getByRole("option", { name: /Qwen3-ASR/ }).click();
  await expect(field).toContainText("Qwen3-ASR");
  expect((await argsFor(page, "transcription_preference")).at(-1)).toEqual({ preference: "qwen" });
});

test("failed transcription preference reads and writes keep the confirmed value honest", async ({ page }) => {
  await page.goto(speech + "&asrReady&senseVoiceReady&transcriptionReadFailure");
  const field = selector(page);
  await expect(field).toHaveAccessibleDescription(/读取失败/);
  await expect(field).toBeDisabled();
  await expect(field).not.toContainText("Qwen3-ASR");
  await page.evaluate(() => {
    window.fixture.failTranscriptionRead = false;
    window.fixture.failTranscriptionSave = true;
  });
  await page.getByRole("button", { name: "重试读取" }).click();
  await expect(field).toContainText("Qwen3-ASR");
  await field.click();
  await page.getByRole("option", { name: /SenseVoiceSmall/ }).click();
  await expect(field).toHaveAccessibleDescription(/保存失败/);
  await expect(field).toContainText("Qwen3-ASR");
  await page.evaluate(() => { window.fixture.failTranscriptionSave = false; });
  await field.click();
  await page.getByRole("option", { name: /SenseVoiceSmall/ }).click();
  await expect(field).toContainText("SenseVoiceSmall");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
});

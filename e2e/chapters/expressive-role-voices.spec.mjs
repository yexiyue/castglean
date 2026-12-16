import { expect } from "@playwright/test";
import { inspectSegment, openRightView, chapterTask } from "../chapter-task.mjs";
import { test } from "../managed-browser.mjs";

test("a prepared voice model explains a temporary memory constraint without prompting another download", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 900, height: 680 } });
  try {
    const url = "http://localhost:1437/settings?fixture=desktop&section=speech&roleVoices=1";
    await page.goto(url);
    const model = page.getByRole("listitem").filter({hasText: "VoxCPM 2B Q8"});
    await expect(model).toContainText("支持朗读语气");
    await expect(page.getByRole("listitem").filter({hasText:"Kokoro"})).not.toContainText("Candle/ORT CPU");
    await page.goto(url + "&voiceMemoryLimit=1");
    await expect(page.getByText(/内存条件暂不满足/)).toBeVisible();
    await expect(page.getByText(/准备后可自动使用/)).toHaveCount(0);
    await page.goto(url + "&voiceMemoryLimit=1&locale=en&theme=dark");
    await expect(page.getByText(/Memory requirements aren't currently met/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(900);
  } finally {
    await page.close();
  }
});

test("the host's first model leads the picker and the voice center, and the role preview keeps its identity", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 } });
  page.setDefaultTimeout(10000);
  try {
    const fixture = "fixture=desktop&roleVoices=1&manyPresetVoices=1&voiceAudition=1&queuedAuditions=1";
    await page.goto(`http://localhost:1437/project/fixture-project?${fixture}&analysis=1`);
    await (await chapterTask(page, "分析本章角色")).click();
    await openRightView(page, "inspector");
    await inspectSegment(page, page.locator("[data-segment-id]").nth(1));
    await page.getByLabel("说话人", { exact: true }).selectOption("character-a");
    await page.getByRole("status").filter({ hasText: /^已保存$/ }).waitFor();
    const panel = page.getByRole("region", { name: "本章声音设置" });
    await panel.getByRole("combobox", { name: "选择音色", exact: true }).click();
    const options = page.getByRole("option").and(page.locator('[data-slot="combobox-item"]'));
    await expect(options.first()).toHaveAccessibleName(/VoxCPM/);
    await options.filter({ hasText: "清朗男声" }).click();
    await panel.getByRole("button", { name: /试听音色「清朗男声/ }).click();
    const card = panel.getByRole("group", { name: /清朗男声/ });
    await expect(card.getByRole("status")).toContainText("正在准备角色声音");
    const request = await page.evaluate(() => window.fixture.calls.find((c) => c.command === "start_voice_job").args.request);
    expect(request).toMatchObject({ backend: "voxcpm", model: "2b-q8_0", voice: { kind: "preset", voice: "cg-v1-m-clear" } });
    await page.evaluate(() => window.fixture.finishAudition(1));
    await card.getByRole("button", { name: "播放结果" }).waitFor();
    await page.goto(`http://localhost:1437/voices?${fixture}`);
    const voices = page.getByRole("button", { name: /打开音色.*试听配置/ });
    await expect(voices.first()).toHaveAccessibleName(/VoxCPM/);
    await page.goto(`http://localhost:1437/voices?${fixture}&speechOrderFailure=1`);
    await expect(voices.first()).toHaveAccessibleName(/公开音色 0/);
  } finally {
    await page.close();
  }
});

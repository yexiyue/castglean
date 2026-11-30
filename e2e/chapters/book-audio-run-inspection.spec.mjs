import { expect, test } from "@playwright/test";

test("inspecting and cancelling a different-mode run preserves the next generation input", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制", exact: true });
  await expect(bar.getByRole("button", { name: "开始听" })).toBeEnabled();

  // The host already has a multi-role job when this narrator workspace polls it.
  await page.evaluate(async () => {
    const { args } = window.fixture.calls.find(({ command }) => command === "chapter_audio_status");
    await window.__TAURI_INTERNALS__.invoke("chapter_audio_start", {
      projectId: args.projectId,
      chapterId: args.chapterId,
      input: { mode: "multi_role", device: null },
      request: { kind: "fresh", inherit_from: null },
    });
  });
  await bar.getByRole("button", { name: "查看", exact: true }).click();
  await bar.getByRole("button", { name: "停止生成" }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.audio.run.status)).toBe("cancelled");
  await expect(bar.getByRole("button", { name: "继续生成", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "返回章节状态", exact: true }).click();
  await bar.getByRole("button", { name: "开始听" }).click();

  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.filter(({ command }) => command === "book_audio_settings")
    .some(({ args }) => args.change?.kind === "mode")).toBe(false);
  expect(calls.filter(({ command }) => command === "chapter_audio_start").at(-1).args)
    .toMatchObject({ input: { mode: "narrator" }, request: { kind: "fresh", inherit_from: null } });
});

test("a failed preference read waits for recovery before checking a generation plan", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("fixture-book-audio-fixture-project", "{");
  });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const alert = page.getByRole("alert").filter({ hasText: "无法读取或保存本书的音频设置。" });
  await expect(alert).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.some(
    ({ command }) => command === "chapter_audio_check" || command === "chapter_audio_start",
  ))).toBe(false);
  await page.evaluate(() => sessionStorage.removeItem("fixture-book-audio-fixture-project"));
  await alert.getByRole("button", { name: "重新读取" }).click();
  await expect(page.getByRole("button", { name: "开始听" })).toBeEnabled();
  await expect(alert).toHaveCount(0);
});

import { expect, test } from "@playwright/test";

test("chapter WAV export uses one fixed slot for progress, cancellation and result actions", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制", exact: true });
  await bar.getByRole("button", { name: "制作本章音频", exact: true }).click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.getByRole("combobox", { name: "选择音色", exact: true }).click();
  await page.getByRole("option", { name: /Heart/ }).click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "生成旁白音频" }).click();
  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    for (const unit of units)
      Object.assign(unit, { status: "done", mediaId: `unit-${unit.index}`, durationMs: 1000 });
    Object.assign(run, { status: "succeeded", completedUnits: units.length,
      finalDurationMs: 4000, currentIndex: null, revision: run.revision + 1 });
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const mock = window.wavExport = { calls: [], reveal: [], pickerCancelled: false, job: null };
    window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
      if (command === "chapter_audio_export") {
        mock.calls.push(args.runId);
        if (mock.pickerCancelled) return null;
        mock.job = { id: `export-${mock.calls.length}`, runId: args.runId,
          revision: 0, status: "running", completed: 0, total: 4, progress: 0.12, filename: "chapter.wav", durationMs: null };
        return { ...mock.job };
      }
      if (command === "chapter_audio_export_status") return { ...mock.job };
      if (command === "chapter_audio_export_cancel") {
        mock.job.status = "cancelled";
        return null;
      }
      if (command === "chapter_audio_export_reveal") {
        mock.reveal.push(args.id);
        return null;
      }
      return invoke(command, args, options);
    };
  });
  const slot = bar.locator('[data-slot="chapter-wav-export"]');
  await expect(slot).toHaveAccessibleName("导出 WAV");
  await expect(slot).toBeEnabled();
  // Closing the voice chooser with Escape can leave another tooltip keyboard-focused.
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(0, 0);
  await slot.hover();
  await expect(page.locator('[data-slot="tooltip-content"]').filter({ hasText: /^导出 WAV$/ })).toBeVisible();
  const before = await slot.boundingBox();
  const barBefore = await bar.boundingBox();
  await page.mouse.move(0, 0);
  await slot.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(slot).toBeFocused();
  await expect(page.locator('[data-slot="tooltip-content"]').filter({ hasText: /^导出 WAV$/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(slot).toHaveAccessibleName("取消 WAV 导出");
  await expect(slot).toBeFocused();
  const progress = bar.getByRole("progressbar", { name: "WAV 导出进度" });
  await expect(progress).toHaveAttribute("value", "0.12");
  await expect(progress).toHaveAttribute("max", "1");
  await page.evaluate(() => { window.wavExport.job.progress = 0.19; });
  await expect(progress).toHaveAttribute("value", "0.19");
  await expect(progress).toHaveAttribute("aria-valuetext", "正在写入 WAV 19%");
  await page.mouse.move(0, 0);
  await slot.hover();
  await expect(page.locator('[data-slot="tooltip-content"]').filter({ hasText: "正在写入 WAV 19% · 取消 WAV 导出" })).toBeVisible();
  expect(await page.evaluate(() => window.wavExport.job.completed)).toBe(0);
  const settings = bar.getByRole("button", { name: "本章音频设置", exact: true });
  await settings.click();
  await page.getByRole("radio", { name: "多角色" }).check();
  await page.keyboard.press("Escape");
  await expect(slot).toHaveCount(0);
  await settings.click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.keyboard.press("Escape");
  await expect(slot).toHaveAccessibleName("取消 WAV 导出");
  await expect(progress).toHaveAttribute("value", "0.19");

  const during = await slot.boundingBox();
  for (const key of ["x", "y", "width", "height"])
    expect(Math.abs(during[key] - before[key])).toBeLessThan(1.1);
  expect((await bar.boundingBox()).height).toBe(barBefore.height);
  await page.evaluate(() => { window.wavExport.job.completed = 4; });
  await expect(progress).not.toHaveAttribute("value");
  await expect(progress).toHaveAttribute("aria-valuetext", "正在保存 WAV");
  await slot.click();
  await expect(slot).toHaveAccessibleName("重试导出 WAV");
  await expect(bar.getByRole("status").filter({ hasText: "WAV 导出已取消" })).toBeAttached();

  await slot.click();
  await expect(slot).toHaveAccessibleName("取消 WAV 导出");
  await page.evaluate(() => Object.assign(window.wavExport.job, { status: "succeeded", completed: 4, durationMs: 4000 }));
  await expect(slot).toHaveAccessibleName("查看已导出的 WAV");
  await slot.click();
  await expect(page.getByText("chapter.wav", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "在文件夹中显示" }).click();
  expect(await page.evaluate(() => window.wavExport.reveal)).toEqual(["export-2"]);
  await page.evaluate(() => { window.wavExport.pickerCancelled = true; });
  await page.getByRole("button", { name: "再次导出 WAV" }).click();
  await expect(slot).toHaveAccessibleName("查看已导出的 WAV");
  expect(await page.evaluate(() => window.wavExport.calls)).toEqual([
    "narrator-run", "narrator-run", "narrator-run",
  ]);
});

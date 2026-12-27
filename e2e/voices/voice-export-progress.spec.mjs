import { expect, test } from "@playwright/test";

const library = "/voices?fixture=desktop&manyVoices=1&library=library";

async function expectSameBounds(button, before) {
  // The press animation can still be settling when the host reports progress.
  await expect.poll(async () => {
    const box = await button.boundingBox();
    if (!box) return Infinity;
    return Math.max(...["x", "y", "width", "height"].map((key) => Math.abs(box[key] - before[key])));
  }).toBeLessThan(1);
}

async function installExportFixture(page) {
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const tasks = new Map();
    const harness = window.voiceExportFixture = {
      calls: [],
      revealed: [],
      cancelled: [],
      cancelPicker: false,
      revealFails: false,
      update(id, state) {
        const task = tasks.get(id);
        Object.assign(task, state, { sequence: task.sequence + 1 });
      },
    };
    window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
      switch (command) {
        case "export_voice_entries": {
          harness.calls.push([...args.ids]);
          if (harness.cancelPicker) return null;
          const id = harness.calls.length * 100;
          tasks.set(id, {
            id, sequence: 1, kind: "Export", state: "Running", stage: "Writing",
            completed: args.ids.length > 1 ? 1 : 0, total: args.ids.length,
            bytes: 2048, items: [], error: null, filename: null, preview: null,
          });
          return id;
        }
        case "voice_transfer_tasks":
          return [...tasks.values()].map((task) => ({ ...task }));
        case "cancel_voice_transfer":
          harness.cancelled.push(args.id);
          harness.update(args.id, { state: "Cancelled", stage: "Completed" });
          return null;
        case "reveal_voice_export":
          harness.revealed.push(args.id);
          if (harness.revealFails) throw { code: "Unavailable", input_index: null };
          return null;
        default:
          return invoke(command, args, options);
      }
    };
  });
}

test("batch export stays in place, reads real stages and retries the same selection", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 680 });
  await page.goto(library);
  await page.getByRole("button", { name: "选择", exact: true }).click();
  const first = page.getByRole("checkbox", { name: "选择音色「海潮」" });
  const second = page.getByRole("checkbox", { name: "选择音色「山风」" });
  await first.check();
  await second.check();
  await installExportFixture(page);
  const slot = page.locator('[data-slot="voice-export-control"]');
  const action = slot.getByRole("button", { name: "导出所选音色" });
  const before = await action.boundingBox();
  await action.focus();
  await page.keyboard.press("Enter");
  const progress = slot.getByRole("progressbar");
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  await expect(progress).toHaveAttribute("aria-valuemax", "2");
  const packing = slot.getByRole("button", { name: "正在打包 1/2" });
  await expect(packing).toBeFocused();
  await expectSameBounds(packing, before);
  await expect(page.getByRole("heading", { name: "导出音色包" })).toHaveCount(0);
  await page.evaluate(() => window.voiceExportFixture.update(100, { stage:"Writing", completed:2 }));
  await expect(slot.getByRole("button", { name: "正在保存音色包" })).toBeVisible();
  await expect(progress).not.toHaveAttribute("aria-valuenow");
  await expect(slot.getByText(/已保存/)).toHaveCount(0);
  await first.uncheck();
  await slot.getByRole("button", { name: "取消导出" }).click();
  await expect(slot.getByRole("status")).toHaveText("导出已取消");
  await expect(slot.getByRole("button", { name: "再次导出" })).toBeEnabled();
  await slot.getByRole("button", { name: "重试导出" }).click();
  expect(await page.evaluate(() => window.voiceExportFixture.calls)).toEqual([
    ["fixture-voice", "fixture-voice-2"], ["fixture-voice", "fixture-voice-2"],
  ]);
  await page.evaluate(() => window.voiceExportFixture.update(200, {
    stage: "Completed", state: "Failed", error: { code: "Disk", input_index: null },
  }));
  await expect(slot.getByRole("alert")).toContainText("磁盘空间不足");
  await slot.getByRole("button", { name: "重试导出" }).click();
  const filename = "a-long-output-filename-that-must-wrap-without-moving-the-export-button.voice";
  await page.evaluate((filename) => window.voiceExportFixture.update(300, {
    stage: "Completed", state: "Completed", completed: 2, filename,
  }), filename);
  await expect(slot.getByRole("status")).toHaveText(`已保存：${filename}`);
  const reveal = slot.getByRole("button", { name: "在文件夹中显示" });
  await expectSameBounds(reveal, before);
  await reveal.click();
  expect(await page.evaluate(() => window.voiceExportFixture.revealed)).toEqual([300]);
  await page.evaluate(() => { window.voiceExportFixture.cancelPicker = true; });
  await slot.getByRole("button", { name: "再次导出" }).click();
  await expect.poll(() => page.evaluate(() => window.voiceExportFixture.calls.length)).toBe(4);
  await expect(slot.getByRole("status")).toHaveText(`已保存：${filename}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(900);
  await page.evaluate(() => { window.voiceExportFixture.cancelPicker = false; });
  await page.getByRole("button", { name: "导出任务", exact: true }).click();
  const tasks = page.getByRole("dialog", { name: "导出任务", exact: true });
  await tasks.getByRole("button", { name: "重试导出", exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => window.voiceExportFixture.calls.at(-1))).toEqual([
    "fixture-voice", "fixture-voice-2",
  ]);

});

test("the clone shortcut explains the original recording before opening the picker", async ({ page }) => {
  await page.goto(library);
  const row = page.getByRole("button", { name: "查看音色「海潮」" }).first();
  await row.waitFor();
  await installExportFixture(page);
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "导出音色包" }).click();
  const scope = page.getByRole("alertdialog", { name: "导出「海潮」的初始录音？" });
  await expect(scope).toContainText("只导出初始录音和转写");
  await scope.getByRole("button", { name: "取消" }).click();
  await expect(scope).toBeHidden();
  expect(await page.evaluate(() => window.voiceExportFixture.calls)).toEqual([]);
});

test("the voice detail owns its export and restores the action when the picker closes", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 680 });
  await page.goto(`${library}&locale=en&theme=dark`);
  await page.getByRole("button", { name: /View.*海潮/ }).first().click();
  const dialog = page.getByRole("region", { name: "海潮", exact: true });
  const menuTrigger = dialog.getByRole("button", { name: "More actions for voice “海潮”", exact: true });
  await expect(menuTrigger).toBeVisible();
  await installExportFixture(page);
  await page.evaluate(() => { window.voiceExportFixture.cancelPicker = true; });
  await menuTrigger.click();
  await page.getByRole("menuitem", { name: "Export voice bundle", exact: true }).click();
  const scope = page.getByRole("alertdialog");
  await expect(scope).toContainText("only the original recording and transcript");
  await scope.getByRole("button", { name: "Confirm export" }).click();
  await expect.poll(() => page.evaluate(() => window.voiceExportFixture.calls.length)).toBe(1);
  const slot = dialog.locator('[data-slot="voice-export-control"]');
  await expect(slot.getByRole("progressbar")).toHaveCount(0);
  await page.evaluate(() => { window.voiceExportFixture.cancelPicker = false; });
  await menuTrigger.click();
  await page.getByRole("menuitem", { name: "Export voice bundle", exact: true }).click();
  await scope.getByRole("button", { name: "Confirm export" }).click();
  await expect(slot.getByRole("progressbar")).toBeVisible();
  await expect(slot.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Export tasks", exact: true }).click();
  const tasks = page.getByRole("dialog", { name: "Export tasks", exact: true });
  await expect(tasks.getByRole("button", { name: "Cancel task", exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.voiceExportFixture.revealFails = true;
    window.voiceExportFixture.update(200, {
      stage: "Completed", state: "Completed", completed: 1, filename: "voice.voice",
    });
  });
  await tasks.getByRole("button", { name: "Show in folder", exact: true }).click();
  await expect(tasks.getByRole("alert")).toBeVisible();
});

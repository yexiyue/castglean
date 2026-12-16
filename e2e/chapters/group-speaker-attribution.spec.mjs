import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { inspectSegment } from "../chapter-task.mjs";
import { test } from "../managed-browser.mjs";

test("batch group dialogue, inherit a shared voice, and override one line", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 950, height: 680 } });
  page.setDefaultTimeout(8_000);
  try {
    await page.goto("http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&groupSpeech=1&manyPresetVoices=1&analyzedCues=1&voiceAudition=1");
    await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "mode", value: "multi_role" }));
    const line = (text) => page.locator("[data-segment-id]").filter({ hasText: text });
    await inspectSegment(page, line("先走吧。"));
    await page.getByRole("button", { name: "归属到群体" }).click();
    const dialog = page.getByRole("dialog", { name: "归属到群体" });
    await dialog.getByRole("checkbox", { name: /再等等/ }).focus();
    await page.keyboard.press("Space");
    await expect(dialog.getByRole("checkbox", { name: /再等等/ })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /风声/ })).toHaveCount(0);
    const selection = dialog.getByRole("button", { name: /已选.*条台词/ });
    await selection.press("Enter");
    await expect(selection).toHaveAttribute("aria-expanded", "true");
    await expect(dialog.locator("ol")).toContainText("再等等");
    await selection.press("Space");
    await expect(selection).toHaveAttribute("aria-expanded", "false");
    await expect(dialog.locator("ol")).not.toBeVisible();
    const choice = dialog.getByRole("checkbox", { name: /再等等/ });
    const label = dialog.locator("label").filter({ hasText: "再等等" });
    await label.click();
    await expect(choice).not.toBeChecked();
    await label.click();
    await expect(choice).toBeChecked();
    await dialog.getByLabel("群体名称").fill("路过的少年");
    await page.evaluate(() => { window.fixture.loseManualReply = true; });
    await dialog.getByRole("button", { name: "保存群体归属" }).click();
    await expect(dialog.getByRole("alert")).toContainText("已保留选择");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "归属到群体" }).click();
    await dialog.getByRole("button", { name: "保存群体归属" }).click();
    await expect(dialog).toBeHidden();
    const writes = await page.evaluate(() => window.fixture.calls.filter(({ command, args }) => command === "chapter_analysis_edit" && args.edit.type === "assign_group"));
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].args, writes[1].args);
    assert.equal(writes[1].args.edit.ids.length, 2);
    await expect(line("先走吧。")).toHaveAttribute("aria-description", /路过的少年 · 匿名发言/);
    await expect(line("再等等。")).toHaveAttribute("aria-description", /路过的少年 · 匿名发言/);
    await expect(line("谁在那儿？")).toHaveAttribute("aria-description", /归属待确认.*未知/);
    await expect(line("快回去。")).toHaveAttribute("aria-description", /归属待确认.*歧义/);

    await page.getByRole("button", { name: "归属到群体" }).click();
    await dialog.getByLabel("发言方式").selectOption("chorus");
    await dialog.getByRole("button", { name: "保存群体归属" }).click();
    await expect(dialog).toBeHidden();
    await expect(line("先走吧。")).toHaveAttribute("aria-description", /路过的少年 · 齐声/);

    const pick = async (action, voice) => {
      await page.getByRole("button", { name: "换个声音", exact: true }).click();
      if (action === "设置共用音色") await page.getByRole("checkbox",{name:"应用到这组台词"}).check();
      await page.getByRole("combobox",{name:"选择音色",exact:true}).click();
      const query = page.getByRole("combobox", { name: "搜索音色" });
      await query.fill(voice);
      await page.getByRole("option").and(page.locator('[data-slot="combobox-item"]')).first().click();
      if (action === "设置共用音色") {
        await page.getByRole("button", {name: /试听音色「公开音色 147」/}).click();
        await expect(page.locator("[data-slot=chapter-audition] [data-audition-text]")).toHaveText("“先走吧。”");
      }
      await page.getByRole('button', {name:/^将「.*」绑定给/}).click();
    };
    await expect(page.getByText("默认使用旁白音色", { exact: true })).toBeVisible();
    await pick("设置共用音色", "voice-147");
    await page.getByText("公开音色 147", { exact: true }).waitFor();
    const tone = page.getByLabel("朗读语气", { exact: true });
    await expect(tone.locator('option[value="auto"]')).toHaveText("自动（紧张）");
    await expect(tone).toHaveAccessibleDescription(/当前音色不支持朗读语气指令/);
    await inspectSegment(page, line("再等等。"));
    await page.getByText("公开音色 147", { exact: true }).waitFor();
    await expect(page.getByText("公开音色 147", { exact: true })).toBeVisible();
    await pick("单句换声", "voice-148");
    await page.getByText("公开音色 148", { exact: true }).waitFor();
    await inspectSegment(page, line("先走吧。"));
    await expect(page.getByText("公开音色 147", { exact: true })).toBeVisible();
    await expect(page.getByText("公开音色 148", { exact: true })).toHaveCount(0);
    await inspectSegment(page, line("再等等。"));
    await page.getByRole("button",{name:"换个声音"}).click();
    await page.getByRole("button", { name: "恢复共用音色" }).click();
    await expect(page.getByText("公开音色 147", { exact: true })).toBeVisible();
    await page.getByRole("button",{name:"换个声音"}).click();
    await page.getByRole("checkbox",{name:"应用到这组台词"}).check();
    await page.getByRole("button", { name: "改用旁白音色" }).click();
    await expect(page.getByText("默认使用旁白音色", { exact: true })).toBeVisible();
    const edits = await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "chapter_group_voice_edit").map(({ args }) => args.edit));
    assert.equal(edits[0].segmentId, null);
    assert.equal(edits[0].voice.voice, "voice-147");
    assert.equal(edits[1].voice.voice, "voice-148");
    assert.equal(edits[2].segmentId, edits[1].segmentId);
    assert.equal(edits[2].voice, null);
    assert.equal(edits[3].segmentId, null);
    assert.equal(edits[3].voice, null);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await page.close();
  }
});

test("the group form is usable in English dark mode at a narrow viewport", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 } });
  page.setDefaultTimeout(8_000);
  try {
    await page.goto("http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&groupSpeech=1&locale=en&theme=dark");
    await inspectSegment(page, page.locator("[data-segment-id]").filter({ hasText: "先走吧。" }));
    await page.getByRole("button", { name: "Assign to group" }).click();
    const dialog = page.getByRole("dialog", { name: "Assign to group" });
    await expect(dialog.getByLabel("Speech mode").getByRole("option", { name: "In unison" })).toBeAttached();
    await expect(dialog.getByLabel("Group name")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save group attribution" })).toBeDisabled();
    assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Assign to group" })).toBeFocused();
  } finally {
    await page.close();
  }
});

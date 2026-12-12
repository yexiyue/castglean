import { expect, test } from "@playwright/test";

for (const locale of ["zh", "en"]) {
  test(`selection attribution drafts a chat request and only edits after confirmation (${locale})`, async ({ page }, testInfo) => {
    const en = locale === "en";
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&locale=${locale}&theme=${en ? "dark" : "light"}`);
    const selected = "我们走吧。";
    await page.locator('[data-source-line="1"]').evaluate((line, text) => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest(".select-none")) continue;
        const start = node.data.indexOf(text);
        if (start < 0) continue;
        getSelection().setBaseAndExtent(node, start, node, start + text.length);
        return;
      }
      throw new Error(`Missing source selection: ${text}`);
    }, selected);
    await page.locator('[data-source-actions="selection"]')
      .getByRole("button", { name: en ? "Suggest attribution with AI" : "AI 建议归属", exact: true }).click();

    const input = page.getByRole("textbox", { name: en ? "Project question or additional details" : "工程问题或补充说明" });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(en ? "Use the surrounding text to suggest an attribution for this selection and explain your reasoning." : "请根据附近原文判断这段选区的归属，并说明依据。");
    const assistant = page.getByRole("complementary", { name: en ? "AI assistant and inspector" : "AI 助手与检查器" });
    await expect(assistant.getByText(selected, { exact: true })).toBeVisible();
    const calls = () => page.evaluate(() => window.fixture.calls.filter(({ command }) =>
      ["agent_start", "chapter_analysis_start", "chapter_analysis_edit"].includes(command),
    ));
    expect(await calls()).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("selection-attribution-draft.png"), animations: "disabled" });

    await assistant.getByRole("button", { name: en ? "Send" : "发送", exact: true }).click();
    const result = assistant.locator('[data-slot="selection-attribution-suggestion"]');
    await expect(assistant.locator('[data-slot="turn-process-trigger"]')).toHaveAttribute("aria-expanded", "false");
    const review = result.getByRole("button", { name: en ? "Review selection attribution" : "核对选区归属", exact: true });
    await expect(review).toBeVisible();
    const [request] = await calls();
    expect(request.command).toBe("agent_start");
    const start = Buffer.byteLength("第1章 山雨\r\n阿岚说：“");
    const range = { start, end: start + Buffer.byteLength(selected) };
    expect(request.args.request.workspaceContext).toMatchObject({
      action: "auto", chapterId: "chapter-0",
      selection: { range, revision: 0 },
    });
    await review.click();
    const dialog = page.getByRole("dialog", { name: en ? "Assign speaker" : "归属给角色" });
    await expect(dialog.getByText(selected, { exact: true })).toBeVisible();
    await expect(dialog.getByLabel(en ? "Speaker" : "说话人")).toHaveValue("character-a");
    await dialog.getByRole("button", { name: en ? "Cancel" : "取消", exact: true }).click();
    expect(await calls()).toHaveLength(1);
    await review.click();
    await dialog.getByRole("button", { name: en ? "Save attribution" : "保存归属", exact: true }).click();
    await expect(dialog).toBeHidden();

    const writes = await calls();
    expect(writes.map(({ command }) => command)).toEqual(["agent_start", "chapter_analysis_edit"]);
    expect(writes[1].args).toMatchObject({
      expectedRevision: 0,
      edit: { type: "assign_range", range, speaker: { type: "existing", character_id: "character-a" } },
    });
    await review.click();
    await expect(assistant.getByText(en ? "The manuscript or attribution changed. Select the passage again." : "原文或归属已变化，请重新选择原文。")).toBeVisible();
    await expect(dialog).toBeHidden();
  });
}

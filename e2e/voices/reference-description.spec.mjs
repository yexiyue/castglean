import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("reference-description-assist", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  try {
    await page.goto("http://localhost:1437/voices/new?fixture=desktop");
    await page.getByRole("tab", { name: "音色克隆" }).click();

    // Empty description: picking audio triggers local analysis and auto-fills description.
    await page.getByRole("button", { name: "选择参考音频" }).click();
    await page.getByText("声音特征与描述选项").click();
    await page.getByText("听感估计").waitFor();
    const descriptionInput = page.getByLabel("声音描述");
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[id$="-recording-description"]');
      return el && el.value.includes("青年女声");
    });
    assert.match(await descriptionInput.inputValue(), /青年女声/);

    // Quick trait button appends to description without overwriting.
    await page.getByRole("button", { name: "温暖柔和" }).click();
    assert.match(await descriptionInput.inputValue(), /温暖柔和/);

    // Manual edits are preserved when replacing reference audio.
    await descriptionInput.fill("自定义手写音色描述");
    await page.getByRole("button", { name: "更换音频" }).click();
    await page.waitForFunction(() => window.fixture.referenceSelections === 2);
    assert.equal(await descriptionInput.inputValue(), "自定义手写音色描述");

    // Explicit regenerate button updates description on demand.
    await page.getByRole("button", { name: /生成描述/ }).click();
    await page.waitForFunction(() => {
      const calls = window.fixture.calls.filter(
        (call) => call.command === "describe_voice_reference_audio",
      );
      return calls.length >= 2;
    });
    assert.match(await descriptionInput.inputValue(), /青年女声/);
  } finally {
    await browser.close();
  }
});

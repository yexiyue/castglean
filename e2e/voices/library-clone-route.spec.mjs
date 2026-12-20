import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

for (const english of [false, true]) {
  test(`confirm library narration model ${english ? "en dark" : "zh light"}`, async ({flowBrowser}) => {
    const page = await flowBrowser.newPage({viewport: {width: english ? 1100 : 1440, height: 800}});
    page.setDefaultTimeout(12000);
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&libraryNarrator=1&roleVoices=1&voiceAudition=1${english ? "&locale=en&theme=dark" : ""}`);
    await page.getByRole("button", { name: english ? "Project characters" : "工程角色", exact: true }).click();
    const selector = page.getByRole("combobox", {name: english ? "Narration model" : "朗读模型"});
    await selector.waitFor();
    assert.equal(await selector.inputValue(), "-1");
    assert.equal(await selector.locator("option").count(), 2);
    await selector.selectOption({label: "VoxCPM 2B Q8"});
    await page.waitForFunction(() => window.fixture.bindingWrites === 1);
    await page.waitForFunction(() => document.querySelector('select option:checked') && Array.from(document.querySelectorAll("select")).some(s => s.selectedOptions[0]?.label === "VoxCPM 2B Q8"));
    const edit = await page.evaluate(() => window.fixture.calls.find(c => c.command === "voice_binding_edit").args.edit);
    assert.deepEqual(edit, {type:"bind_clone", voice:{kind:"library",id:"fixture-voice"},backend:"voxcpm",model:"2b-q8_0"});
    await page.getByRole("button",{name:english ? "Reconfirm" : "重新确认",exact:true}).click();
    await page.waitForFunction(() => window.fixture.bindingWrites === 2);
    await page.getByRole("button",{name:english ? "Preview narration" : "试听朗读",exact:true}).click();
    await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "start_voice_job"));
    const request = await page.evaluate(() => window.fixture.calls.find(c => c.command === "start_voice_job").args.request);
    assert.deepEqual(request.voice,edit.voice);
    assert.equal(request.model,edit.model);
    assert.equal(request.backend,edit.backend);
    await selector.scrollIntoViewIfNeeded();
    await page.screenshot({path: `/tmp/cg-route-${english}.png`});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  });
}

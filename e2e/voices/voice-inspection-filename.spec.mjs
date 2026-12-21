import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("voice-inspection-filename", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
try {
  await page.goto("http://localhost:1437/voices?fixture=desktop&voiceInspect=1&library=library");
  await page.getByRole("button", { name: "导入音色包", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "导入音色包" });
  await dialog.getByRole("button", { name: "选择音色包" }).click();
  const legacy = dialog.getByRole("alert").filter({ hasText: "坏.voice" });
  await legacy.waitFor();
  assert.match(await legacy.innerText(), /v3.*WAV.*逐字稿/);
  await dialog.getByRole("checkbox", { name: "坏.voice", exact: true }).uncheck();
  await dialog.getByRole("button", { name: "重新检查所选文件" }).click();
  const invalid = dialog.getByRole("alert").filter({ hasText: "另一坏.voice" });
  await invalid.waitFor();
  assert.match(await invalid.innerText(), /结构或信息无效/);
  const calls = await page.evaluate(() => window.fixture.calls.filter((call) => call.command === "inspect_voice_packages").map((call) => call.args.indices));
  assert.deepEqual(calls, [[0, 1, 2], [0, 2]]);
  console.log("PASS inspection error filename follows submitted file order after exclusion");
} finally { await browser.close(); }
});

test("unsupported voice format explains how to rebuild in English", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 720, height: 520 } });
  try {
    await page.goto("/voices?fixture=desktop&voiceInspect=1&library=library&locale=en&theme=dark");
    await page.getByRole("button", { name: "Import voice bundle", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Import voice bundle" });
    await dialog.getByRole("button", { name: "Choose voice bundle" }).click();
    const alert = dialog.getByRole("alert").filter({ hasText: "坏.voice" });
    await alert.waitFor();
    assert.match(await alert.innerText(), /v3.*WAV.*transcript/);
    assert.ok(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await page.evaluate(() => window.fixture.calls.some((c) => c.command === "import_voice_entries")), false);
  } finally { await browser.close(); }
});

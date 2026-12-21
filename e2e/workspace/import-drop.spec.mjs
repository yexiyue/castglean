import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("import-drop", async ({ flowBrowser: browser }) => {
const errors = [];
const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
page.setDefaultTimeout(10000);
page.on("pageerror", (error) => errors.push(error.message));
const calls = (command) => page.evaluate((command) => window.fixture.calls.filter((call) => call.command === command).length, command);
try {
  await page.goto("http://localhost:1437/?empty=1&fixture=desktop&onboardingCompleted=1");
  const importer = page.getByRole("main", { name: "导入小说" });
  const wholeBook = importer.getByRole("radio", { name: "整本自动分章", exact: true });
  await page.getByRole("button", { name: "导入小说", exact: true }).waitFor();

  // 拖入 → 全窗口提示；离开 → 提示消失。
  await page.evaluate(() => window.fixture.fireDragEvent("enter", ["/tmp/公开样本.txt"]));
  await page.getByText("松开以导入小说", { exact: true }).waitFor();
  await page.evaluate(() => window.fixture.fireDragEvent("over", []));
  await page.getByText("松开以导入小说", { exact: true }).waitFor();
  await page.evaluate(() => window.fixture.fireDragEvent("leave", []));
  assert.equal(await page.getByText("松开以导入小说", { exact: true }).count(), 0);
  assert.equal(await calls("local_source_accept"), 0);

  await page.evaluate(() => window.fixture.fireDragEvent("drop", ["/tmp/小册子.pdf"]));
  await page.getByText("仅支持 TXT 文件，请检查拖入或选择的文件。", { exact: true }).waitFor();
  assert.equal(await wholeBook.getAttribute("aria-checked"), "true");
  assert.equal(await calls("local_project_import"), 0);
  await page.evaluate(() => window.fixture.fireDragEvent("drop", ["/tmp/公开样本.txt"]));
  await importer.getByText("公开样本.txt", { exact: true }).waitFor();
  assert.equal(await calls("local_project_import"), 0);
  await page.getByRole("button", { name: "导入 1 个文件", exact: true }).click();
  await page.waitForURL("**/project/created-project**");
  assert.equal(await calls("local_project_import"), 1);
  assert.equal(await calls("local_source_accept"), 2);
  assert.deepEqual(errors, []);
  console.log("PASS drag-drop import overlay, acceptance path and format rejection");
} finally {
  await browser.close();
}
});

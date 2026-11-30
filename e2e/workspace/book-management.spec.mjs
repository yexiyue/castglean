import { expect, test } from "@playwright/test";

test("import format opens over the current chapter; deleting is explicit and retryable", async ({page}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1");
  const directory = page.getByTitle("章节更多操作",{exact:true});
  await directory.click();
  await page.getByRole("menuitem",{name:"小说格式",exact:true}).click();
  await page.getByRole("menuitemradio",{name:"每个文件作为一章"}).click();
  expect(new URL(page.url()).pathname).toBe("/project/fixture-project");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await directory.click();
  await page.getByRole("menuitem",{name:"删除小说",exact:true}).click();
  const confirm = page.getByRole("dialog",{name:/删除《/});
  await confirm.getByRole("button",{name:"取消"}).click();
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "local_project_delete"))).toHaveLength(0);
  await directory.click();
  await page.getByRole("menuitem",{name:"删除小说",exact:true}).click();
  await page.evaluate(() => { window.fixture.blockBookDeletion = true; });
  await confirm.getByRole("button",{name:"删除小说"}).click();
  await expect(confirm.getByRole("alert")).toContainText("任务");
  await page.evaluate(() => { window.fixture.blockBookDeletion = false; });
  await confirm.getByRole("button",{name:"删除小说"}).click();
  await expect(confirm).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await expect(page.getByRole("link",{name:/山海之间/})).toHaveCount(0);
});

test("shelf removal leaves other books available in a small dark window", async ({page}) => {
  await page.setViewportSize({width: 960,height:680});
  await page.goto("/?fixture=desktop&manyProjects=1&theme=dark&locale=en");
  await page.getByRole("button",{name:"Delete “雨夜航班”",exact:true}).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeInViewport();
  await dialog.getByRole("button",{name:"Delete book",exact:true}).click();
  await expect(page.getByRole("link",{name:/雨夜航班/})).toHaveCount(0);
  await expect(page.getByRole("link",{name:/松林信使/})).toBeVisible();
});

test("append from the chapter directory refreshes the same open book", async ({page}) => {
  await page.goto("/?fixture=desktop&empty=1&onboardingCompleted=1");
  await page.evaluate(() => { window.fixture.selectionResult = "file"; });
  await page.getByRole("button", {name:"导入小说",exact:true}).click();
  await page.waitForURL("**/project/created-project**");
  await page.getByTitle("章节更多操作",{exact:true}).click();
  await page.getByRole("menuitem", {name:"小说格式",exact:true}).click();
  await page.getByRole("menuitemradio",{name:"每个文件作为一章"}).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByTitle("章节更多操作",{exact:true}).click();
  await page.getByRole("menuitem",{name:"追加原文文件",exact:true}).click();
  const form = page.getByRole("dialog", {name:"导入小说"});
  await expect(form.getByLabel("TXT 导入方式")).toHaveValue("chapters");
  await page.evaluate(() => { window.fixture.selectedFiles = [{id:"extra",filename:"续篇.txt",encoding:"utf-8",bytes:80,samples:["第二章"]}]; });
  await form.getByRole("button",{name:"选择 TXT 文件"}).click();
  await form.getByRole("button",{name:"导入小说",exact:true}).click();
  await expect(form).toHaveCount(0);
  const imports = await page.evaluate(() => window.fixture.calls.filter(c=>c.command==="local_project_import").map(c=>c.args.request));
  expect(imports.map(req=>[req.projectId,req.split])).toEqual([["created-project",true],["created-project",false]]);
  await expect(page.getByRole("button",{name:"下一章",exact:true})).toBeEnabled();
});

for (const [mode, label] of [
  ["chapters", "每个文件作为一章"],
  ["separate", "每个文件单独成书"],
]) {
  test(`chapter menu imports in ${mode} mode and resumes the same batch`, async ({
    page,
  }) => {
    await page.goto(
      "/project/fixture-project?fixture=desktop&onboardingCompleted=1",
    );
    const menu = page.getByTitle("章节更多操作", { exact: true });
    const form = page.getByRole("dialog", { name: "导入小说" });
    await menu.click();
    await page.getByRole("menuitem", { name: "小说格式", exact: true }).click();
    await page.getByRole("menuitemradio", { name: label }).click();
    await page.evaluate(() => {
      window.fixture.selectedFiles = ["a", "b"].map((id) => ({
        id,
        filename: id + ".txt",
        encoding: "utf-8",
        bytes: 80,
        samples: ["第一章"],
      }));
      window.fixture.failImportSelection = "b";
    });
    await menu.click();
    await page.getByRole("menuitem", { name: "导入小说", exact: true }).click();
    await expect(form.getByLabel("TXT 导入方式")).toHaveValue(mode);
    await form.getByRole("button", { name: "导入小说", exact: true }).click();
    await expect(form.getByRole("alert").first()).toBeVisible();
    await form.getByRole("button", { name: "返回章节", exact: true }).click();
    if (mode === "separate") {
      await menu.click();
      await page.getByRole("menuitem", { name: "删除小说", exact: true }).click();
      const deletion = page.getByRole("dialog", { name: /删除《/ });
      await deletion.getByRole("button", { name: "删除小说", exact: true }).click();
      await expect(deletion.getByRole("alert")).toContainText("任务");
      await deletion.getByRole("button", { name: "取消", exact: true }).click();
    }
    await menu.click();
    await page.getByRole("menuitem", { name: "导入小说", exact: true }).click();
    await expect(form.getByLabel("TXT 导入方式")).toHaveValue(mode);
    await page.evaluate(() => {
      window.fixture.failImportSelection = null;
    });
    await form.getByRole("button", { name: "导入小说", exact: true }).click();
    await expect(form).toHaveCount(0);
    const imports = await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "local_project_import")
        .map((c) => c.args.request),
    );
    expect(imports.map((r) => r.selectionId)).toEqual(["a", "b", "b"]);
    expect(imports.map((r) => r.split)).toEqual(
      Array(3).fill(mode === "separate"),
    );
    expect(new Set(imports.map((r) => r.projectId)).size).toBe(
      mode === "separate" ? 2 : 1,
    );
  });
}

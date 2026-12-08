import { expect, test } from "@playwright/test";

// 导入是独立页面：所有入口只进入 /import，文件选择器由页内的「选择 TXT 文件」或拖放触发。
const importPage = (page, name = "导入小说") =>
  page.getByRole("main", { name, exact: true });
const submit = (page, count) =>
  page.getByRole("button", { name: `导入 ${count} 个文件`, exact: true });
const calls = (page, command) =>
  page.evaluate(
    (command) =>
      window.fixture.calls.filter((call) => call.command === command).length,
    command,
  );
const pathname = (page) => new URL(page.url()).pathname;
const sample = (id, encoding = "utf-8") => ({
  id,
  filename: `${id}.txt`,
  encoding,
  bytes: 1024,
  samples: ["第一章 山雨", "第二章 来客", "第三章 归途"],
});

test("shelf entry opens the import page without a file picker and returns focus on back", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  // 书架页头：搜索与导入入口，没有已打开工程切换，网格里没有导入卡片。
  await expect(
    page.getByRole("button", { name: "已打开的工程", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "工程", exact: true })
      .getByRole("button", { name: "导入小说", exact: true }),
  ).toHaveCount(0);
  const entry = page.getByRole("button", { name: "导入小说", exact: true });
  await entry.click();
  await page.waitForURL((url) => url.pathname === "/import");
  const main = importPage(page);
  await expect(
    main.getByRole("button", { name: "选择 TXT 文件", exact: true }),
  ).toBeVisible();
  expect(await calls(page, "local_source_select")).toBe(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // 还没有文件：只有拖放区与导入方式，没有工程名称，也没有主操作。
  await expect(main.getByText("拖放 TXT 到此处")).toBeVisible();
  await expect(main.getByRole("combobox", { name: "TXT 导入方式" })).toHaveValue(
    "book",
  );
  await expect(main.getByRole("textbox", { name: "工程名称" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^导入 \d+ 个文件$/ }),
  ).toHaveCount(0);

  // 取消系统文件选择：停留在导入页，可再次选择。
  await main.getByRole("button", { name: "选择 TXT 文件", exact: true }).click();
  await page.waitForFunction(() =>
    window.fixture.calls.some((call) => call.command === "local_source_select"),
  );
  await expect(main).toBeVisible();
  expect(pathname(page)).toBe("/import");
  await expect(
    main.getByRole("button", { name: "选择 TXT 文件", exact: true }),
  ).toBeEnabled();

  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(entry).toBeFocused();
});

test("opening /import directly shows a new import and replays nothing on reload", async ({
  page,
}) => {
  await page.goto("/import?fixture=desktop&onboardingCompleted=1");
  await expect(importPage(page).getByText("拖放 TXT 到此处")).toBeVisible();
  await page.reload();
  await expect(importPage(page).getByText("拖放 TXT 到此处")).toBeVisible();
  expect(await calls(page, "local_source_select")).toBe(0);
  expect(await calls(page, "local_source_accept")).toBe(0);
});

test("back from a draft opened through search restores focus to the search trigger", async ({ page }) => {
  await page.goto("/?fixture=desktop&unfinishedProject=1&onboardingCompleted=1");
  const search = page.getByRole("button", { name: "全局搜索", exact: true });
  await search.click();
  await page.getByRole("option", { name: /山海之间/ }).click();
  await expect(importPage(page)).toBeVisible();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(search).toBeFocused();
});

test("chosen files collapse the dropzone and the page header submits a long list", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  await page.evaluate(() => {
    window.fixture.selectedFiles = Array.from({ length: 14 }, (_, index) => ({
      id: `part-${index}`,
      filename: `公开样本_第${index + 1}卷.txt`,
      encoding: index === 0 ? "gb18030" : "utf-8",
      bytes: 4_380_000,
      samples: [
        "《公开样本》  作者：测试\n章节范围：1-500章\n来源：合成测试文本，仅用于界面验收。".repeat(6),
        "但是另一边也不好过。\n\n腐蚀黑蜈不停地喷着绿色的烟雾。".repeat(8),
        "更多精彩小说，请访问合成来源。",
      ],
    }));
  });
  await page.getByRole("button", { name: "导入小说", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  await importPage(page)
    .getByRole("button", { name: "选择 TXT 文件", exact: true })
    .click();
  const main = importPage(page);
  await expect(main.getByText("公开样本_第14卷.txt", { exact: true })).toBeVisible();
  // 拖放区收为继续添加条。
  await expect(main.getByText("拖放 TXT 到此处")).toHaveCount(0);
  await expect(main.getByText("拖放或选择更多 TXT 文件")).toBeVisible();
  await expect(
    main.getByRole("combobox", { name: /的 TXT 字符编码/ }),
  ).toHaveCount(14);
  await expect(submit(page, 14)).toBeVisible();

  // 工程名称为空：校验失败并把焦点移到输入框。
  const title = main.getByRole("textbox", { name: "工程名称", exact: true });
  await expect(title).toHaveValue("公开样本_第1卷");
  await title.fill(" ");
  await submit(page, 14).click();
  await page.getByText("请输入工程名称。", { exact: true }).waitFor();
  expect(
    await title.evaluate((element) => element === document.activeElement),
  ).toBe(true);

  // 列表滚到底部后，页头主操作仍在视口内且可直接提交。
  await title.fill("公开样本");
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("*")) {
      if (element.scrollTop === 0 && element.scrollHeight > element.clientHeight + 40) {
        element.scrollTop = element.scrollHeight;
        return;
      }
    }
  });
  await expect(submit(page, 14)).toBeInViewport();
  expect(await calls(page, "local_project_import")).toBe(0);
  await submit(page, 14).click();
  await page.waitForURL("**/project/created-project**");
  expect(await calls(page, "local_project_import")).toBe(14);
  // 导入页记录被替换：后退回到书架，而不是空的导入表单。
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/");
});

test("chapter menu entry shows the target book and returns focus to the title", async ({
  page,
}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1");
  const menu = page.getByTitle("章节更多操作", { exact: true });
  await menu.click();
  await page.getByRole("menuitem", { name: "追加原文文件", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  const main = importPage(page);
  await expect(main.getByText("导入到", { exact: true })).toBeVisible();
  await expect(main.getByText("山海之间", { exact: true }).first()).toBeVisible();
  await expect(main.getByRole("textbox", { name: "工程名称" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "返回章节", exact: true }),
  ).toBeVisible();
  expect(await calls(page, "local_source_select")).toBe(0);

  await page.getByRole("button", { name: "返回", exact: true }).click();
  await menu.waitFor();
  expect(pathname(page)).toBe("/project/fixture-project");
  await expect(menu).toBeFocused();
});

test("dropping files on the import page highlights the window and imports a clean TXT", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  await page.getByRole("button", { name: "导入小说", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  await expect(importPage(page).getByText("拖放 TXT 到此处")).toBeVisible();
  await page.evaluate(() =>
    window.fixture.fireDragEvent("enter", ["/tmp/公开样本.txt"]),
  );
  await expect(page.getByText("松开以导入 TXT", { exact: true })).toBeVisible();
  await expect(page.getByText("仅支持 .txt 文件", { exact: true })).toBeVisible();
  await page.evaluate(() => window.fixture.fireDragEvent("leave", []));
  await expect(page.getByText("松开以导入 TXT", { exact: true })).toHaveCount(0);

  await page.evaluate(() =>
    window.fixture.fireDragEvent("drop", ["/tmp/小册子.pdf"]),
  );
  await page
    .getByText("仅支持 TXT 文件，请检查拖入或选择的文件。", { exact: true })
    .waitFor();
  expect(await calls(page, "local_source_accept")).toBe(1);
  expect(await calls(page, "local_project_import")).toBe(0);
  expect(pathname(page)).toBe("/import");
  await expect(importPage(page).getByText("拖放 TXT 到此处")).toBeVisible();

  await page.evaluate(() =>
    window.fixture.fireDragEvent("drop", ["/tmp/公开样本.txt"]),
  );
  await page.waitForURL("**/project/created-project**");
  expect(await calls(page, "local_source_accept")).toBe(2);
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/");
});

for (const entry of ["shelf", "import page"]) {
  test(`leaving during a drop from the ${entry} releases the selection`, async ({ page }) => {
    await page.goto("/?fixture=desktop&onboardingCompleted=1");
    if (entry === "import page") {
      await page.getByRole("button", { name: "导入小说", exact: true }).click();
      await expect(importPage(page)).toBeVisible();
    } else {
      await expect(page.getByRole("main", { name: "书架" })).toBeVisible();
    }
    await page.evaluate(async () => {
      const { commands } = await import("/src/lib/bindings.ts");
      const accept = commands.localSourceAccept;
      commands.localSourceAccept = async (paths) => {
        const files = await accept(paths);
        await new Promise((resolve) => {
          window.fixture.finishDrop = resolve;
        });
        return files;
      };
      window.fixture.fireDragEvent("drop", ["/tmp/公开样本.txt"]);
    });
    await page.waitForFunction(() => typeof window.fixture.finishDrop === "function");
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await expect(importPage(page)).toHaveCount(0);
    await page.evaluate(() => window.fixture.finishDrop());
    await expect.poll(() => calls(page, "local_source_release")).toBe(1);
    expect(await calls(page, "local_project_create")).toBe(0);
    expect(await calls(page, "local_project_import")).toBe(0);
    expect(pathname(page)).toBe("/");
  });
}

test("navigation is blocked while a batch import is running", async ({ page }) => {
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  await page.evaluate(
    (files) => {
      window.fixture.selectedFiles = files;
    },
    [sample("first"), sample("second")],
  );
  await page.getByRole("button", { name: "导入小说", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  await importPage(page)
    .getByRole("button", { name: "选择 TXT 文件", exact: true })
    .click();
  await submit(page, 2).waitFor();
  // 只挂起第一笔导入，用来观察进行中的界面。
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const original = commands.localProjectImport;
    let first = true;
    commands.localProjectImport = async (...args) => {
      if (first) {
        first = false;
        await new Promise((resolve) => {
          window.fixture.releaseImport = resolve;
        });
      }
      return original(...args);
    };
  });
  await submit(page, 2).click();
  const running = page.getByRole("button", { name: "正在导入…", exact: true });
  await expect(running).toBeDisabled();
  await page.getByRole("link", { name: "音色中心", exact: true }).click();
  await page.waitForTimeout(400);
  expect(pathname(page)).toBe("/import");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.waitForTimeout(400);
  expect(pathname(page)).toBe("/import");
  // 批次已经开始（新书已建），第一笔导入仍被挂起。
  expect(await calls(page, "local_project_create")).toBe(1);
  expect(await calls(page, "local_project_import")).toBe(0);

  await page.evaluate(() => window.fixture.releaseImport());
  await page.waitForURL("**/project/created-project**");
  expect(await calls(page, "local_project_import")).toBe(2);
});

test("/import fits a 1024x680 window in every mode, language and theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // 超长文件名与不含空格的长串，用来压文件行和编码预览的换行。
  const longFiles = [
    {
      id: "long",
      filename: `${"公开样本_很长很长的文件名_".repeat(6)}第1卷.txt`,
      encoding: "gb18030",
      bytes: 4_380_000,
      samples: [
        "《公开样本》  作者：测试\n章节范围：1-500章\n来源：合成测试文本，仅用于界面验收。".repeat(6),
        "NoSpacesNoSpacesNoSpacesNoSpacesNoSpacesNoSpacesNoSpacesNoSpacesNoSpacesNoSpacesNoSpaces",
        "更多精彩小说，请访问合成来源。",
      ],
    },
    sample("second"),
  ];
  // 页面不横向溢出，容器里也没有被裁掉的内容；读屏专用的 sr-only 与可滚动的预览除外。
  const overflows = () =>
    page.evaluate(() => {
      // 表单控件里的长文本靠自身滚动，不算布局溢出。
      const controls = ["INPUT", "TEXTAREA", "SELECT"];
      const clipped = [...document.querySelectorAll("*")]
        .filter(
          (element) =>
            !controls.includes(element.tagName) &&
            !element.classList.contains("sr-only") &&
            element.scrollWidth > element.clientWidth + 1 &&
            getComputedStyle(element).overflowX !== "visible",
        )
        .map((element) => `${element.tagName} ${element.className}`.slice(0, 80));
      return [
        document.documentElement.scrollWidth > window.innerWidth + 1 && "document",
        ...clipped,
      ].filter(Boolean);
    });
  for (const mode of ["browser", "desktop"]) {
    for (const locale of ["zh", "en"]) {
      for (const theme of ["light", "dark"]) {
        const label = `${mode} ${locale} ${theme}`;
        const zh = locale === "zh";
        await page.goto(`/import?fixture=${mode}&locale=${locale}&theme=${theme}`);
        const main = importPage(page, zh ? "导入小说" : "Import novel");
        await expect(main).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(await overflows(), `${label} empty`).toEqual([]);
        if (mode !== "desktop") continue;
        await page.evaluate(
          (files) => {
            window.fixture.selectedFiles = files;
          },
          longFiles,
        );
        await main
          .getByRole("button", { name: zh ? "选择 TXT 文件" : "Choose TXT files", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: zh ? "导入 2 个文件" : "Import 2 files", exact: true }),
        ).toBeVisible();
        expect(await overflows(), `${label} files`).toEqual([]);
      }
    }
  }
  expect(errors).toEqual([]);
});

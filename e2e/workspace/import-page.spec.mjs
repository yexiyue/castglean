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
  // 还没有文件：只有居中拖放区与一键分段导入方式，没有书名输入框，也没有主操作。
  await expect(main.getByText("拖放 TXT 到此处")).toBeVisible();
  await expect(
    main.getByRole("radiogroup", { name: "TXT 导入方式" }),
  ).toBeVisible();
  await expect(
    main.getByRole("radio", { name: "整本自动分章", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(main.getByRole("textbox", { name: "书名" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^导入 \d+ 个文件$/ }),
  ).toHaveCount(0);
  // 空态拖放区与分段选择器水平居中对齐，且在内容区中垂直居中。
  const emptyGeometry = await page.evaluate(() => {
    const drop = document.querySelector("[data-import-choose]")?.getBoundingClientRect();
    const modes = document.querySelector("[role='radiogroup']")?.getBoundingClientRect();
    return {
      centerDelta:
        drop && modes
          ? Math.abs(
              drop.left + drop.width / 2 - (modes.left + modes.width / 2),
            )
          : -1,
      topMargin: drop ? drop.top : 0,
    };
  });
  expect(emptyGeometry.centerDelta).toBeLessThanOrEqual(2);
  expect(emptyGeometry.topMargin).toBeGreaterThan(100);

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
  // 大块拖放区收成队列右上角的「添加文件」按钮，不再占满首屏顶部。
  await expect(main.getByText("拖放 TXT 到此处")).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: "添加文件", exact: true }),
  ).toBeVisible();
  await expect(main.getByRole("listitem")).toHaveCount(14);
  // 正常多文件默认紧凑展示，展开单行即可切换编码。
  await main.getByRole("button", { name: "公开样本_第1卷.txt", exact: true }).click();
  await expect(
    main.getByRole("combobox", { name: "公开样本_第1卷.txt 的 TXT 字符编码", exact: true }),
  ).toHaveValue("gb18030");
  await expect(submit(page, 14)).toBeVisible();

  // 书名自动剥离分卷后缀；清空后校验失败并把焦点移到输入框。
  const title = main.getByRole("textbox", { name: "书名", exact: true });
  await expect(title).toHaveValue("公开样本");
  await title.fill(" ");
  await submit(page, 14).click();
  await page.getByText("请输入书名。", { exact: true }).waitFor();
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
  await expect(main.getByRole("textbox", { name: "书名" })).toHaveCount(0);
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
  await expect(importPage(page).getByText("公开样本.txt", { exact: true })).toBeVisible();
  await expect(importPage(page).getByRole("textbox", { name: "书名", exact: true })).toHaveValue("公开样本");
  await submit(page, 1).click();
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

test("navigation is blocked and rows stay in place while a batch import is running", async ({ page }) => {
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
  // 分步挂起两笔导入，用来验证进行中禁止离开、且条目留在原位更新状态而不是逐个消失。
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const original = commands.localProjectImport;
    let count = 0;
    commands.localProjectImport = async (...args) => {
      count += 1;
      if (count === 1) {
        await new Promise((resolve) => {
          window.fixture.releaseImport = resolve;
        });
      } else if (count === 2) {
        await new Promise((resolve) => {
          window.fixture.releaseSecondImport = resolve;
        });
      }
      return original(...args);
    };
  });
  await submit(page, 2).click();
  const running = page.getByRole("button", { name: "正在导入 1/2…", exact: true });
  await expect(running).toBeDisabled();
  const main = importPage(page);
  await expect(main.getByRole("listitem")).toHaveCount(2);
  await expect(main.locator("[data-import-row-status='importing']")).toHaveCount(1);
  await expect(main.locator("[data-import-row-status='queued']")).toHaveCount(1);
  await expect(main.getByRole("progressbar", { name: "导入进度" })).toBeVisible();
  await page.getByRole("link", { name: "音色中心", exact: true }).click();
  await expect(
    page.getByText("正在导入文件，当前批次完成后即可离开。", { exact: true }),
  ).toBeVisible();
  expect(pathname(page)).toBe("/import");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.waitForTimeout(400);
  expect(pathname(page)).toBe("/import");
  // 批次已经开始（新书已建），第一笔导入仍被挂起。
  expect(await calls(page, "local_project_create")).toBe(1);
  expect(await calls(page, "local_project_import")).toBe(0);

  await page.evaluate(() => window.fixture.releaseImport());
  // 第一笔完成后留在原位变为「已导入」，第二笔开始导入且不自动展开编码预览，列表总数仍为 2。
  await expect(
    page.getByRole("button", { name: "正在导入 2/2…", exact: true }),
  ).toBeVisible();
  await expect(main.getByRole("listitem")).toHaveCount(2);
  await expect(main.locator("[data-import-row-status='done']")).toHaveCount(1);
  await expect(main.locator("[data-import-row-status='importing']")).toHaveCount(1);
  await expect(main.getByText("first.txt", { exact: true })).toBeVisible();
  await expect(main.getByRole("combobox", { name: /的 TXT 字符编码/ })).toHaveCount(0);

  await page.evaluate(() => window.fixture.releaseSecondImport());
  await page.waitForURL("**/project/created-project**");
  expect(await calls(page, "local_project_import")).toBe(2);
});

test("simplified multi-volume flow auto-sorts, shows compact excerpts, auto-expands garbled files, confirms single file before import and returns to shelf on separate submit", async ({
  page,
}) => {
  // 1. 单个无乱码的 GB18030 TXT 先进入确认页，允许修改书名后再导入。
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  await page.evaluate(() => {
    window.fixture.selectedFiles = [
      {
        id: "single-gb",
        filename: "单本中文小说.txt",
        encoding: "gb18030",
        bytes: 1_200_000,
        samples: ["第一章 起始", "正常中文段落。", "结尾。"],
      },
    ];
  });
  await page.getByRole("button", { name: "导入小说", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  await importPage(page)
    .getByRole("button", { name: "选择 TXT 文件", exact: true })
    .click();
  await expect(
    importPage(page).getByRole("textbox", { name: "书名", exact: true }),
  ).toHaveValue("单本中文小说");
  await importPage(page)
    .getByRole("textbox", { name: "书名", exact: true })
    .fill("修订后的书名");
  await submit(page, 1).click();
  await page.waitForURL("**/project/created-project**");
  expect(await calls(page, "local_project_import")).toBe(1);

  // 2. 多卷文件：自动按自然数字序排列、正常项紧凑一行摘录、乱码项自动展开并支持一键应用到全部。
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  await page.evaluate(() => {
    window.fixture.selectedFiles = [
      {
        id: "vol-3",
        filename: "山海长卷_1501-2000章.txt",
        encoding: "gb18030",
        bytes: 2_150_000,
        samples: ["来源：公开测试", "远山薄雾渐散，晨风拂过石阶。", "\n\n结尾测试。"],
      },
      {
        id: "vol-2",
        filename: "山海长卷_1001-1500章.txt",
        encoding: "gb18030",
        bytes: 2_370_000,
        samples: ["来源：公开测试", "含有乱码\uFFFD的段落。", "结尾测试。"],
      },
      {
        id: "vol-1",
        filename: "山海长卷_1-500章.txt",
        encoding: "gb18030",
        bytes: 1_900_000,
        samples: ["来源：公开测试", "第一章正文。", "结尾测试。"],
      },
    ];
  });
  await page.getByRole("button", { name: "导入小说", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  const main = importPage(page);
  await main.getByRole("button", { name: "选择 TXT 文件", exact: true }).click();

  // 智能书名 + 自动自然排序（0 点击即为 1-500 -> 1001-1500 -> 1501-2000）。
  const title = main.getByRole("textbox", { name: "书名", exact: true });
  await expect(title).toHaveValue("山海长卷");
  const initialOrder = await main
    .locator("li [data-import-filename]")
    .allTextContents();
  expect(initialOrder).toEqual([
    "山海长卷_1-500章.txt",
    "山海长卷_1001-1500章.txt",
    "山海长卷_1501-2000章.txt",
  ]);
  // 正常卷紧凑展示中间正文摘录，点击摘录行即可展开；仅乱码卷自动展开并显示警示与编码下拉。
  await expect(main.getByText("第一章正文。", { exact: true })).toBeVisible();
  await expect(main.getByText("远山薄雾渐散，晨风拂过石阶。", { exact: true })).toBeVisible();
  await expect(main.getByText("1 个疑似乱码", { exact: true })).toBeVisible();
  await expect(main.getByRole("combobox", { name: /的 TXT 字符编码/ })).toHaveCount(1);
  await main.getByText("第一章正文。", { exact: true }).click();
  await expect(main.getByRole("combobox", { name: /的 TXT 字符编码/ })).toHaveCount(2);
  await main.getByRole("button", { name: "山海长卷_1-500章.txt", exact: true }).click();
  await expect(main.getByRole("combobox", { name: /的 TXT 字符编码/ })).toHaveCount(1);

  // 在自动展开的乱码项内切换编码，并用「应用到全部」一步同步给其余文件。
  await page.evaluate(() => {
    window.fixture.selectedFiles[1].samples = [
      "来源：公开测试",
      "切换编码后的正常中文段落。",
      "结尾测试。",
    ];
  });
  await main
    .getByRole("combobox", { name: "山海长卷_1001-1500章.txt 的 TXT 字符编码", exact: true })
    .selectOption("utf-8");
  await expect(main.getByText("1 个疑似乱码", { exact: true })).toHaveCount(0);
  const applyAll = main.getByRole("button", {
    name: "将 UTF-8 应用到全部文件",
    exact: true,
  });
  await applyAll.click();
  await expect(applyAll).toBeDisabled();

  // 手动微调顺序：将第二项上移一位。
  await main
    .getByRole("button", { name: "将 山海长卷_1001-1500章.txt 上移一位", exact: true })
    .click();
  const orderAfterMove = await main
    .locator("li [data-import-filename]")
    .allTextContents();
  expect(orderAfterMove).toEqual([
    "山海长卷_1001-1500章.txt",
    "山海长卷_1-500章.txt",
    "山海长卷_1501-2000章.txt",
  ]);

  // 移除第一项后焦点落到相邻控件，而不是回退到 body。
  await main
    .getByRole("button", { name: "移除 山海长卷_1001-1500章.txt", exact: true })
    .click();
  await expect(main.getByText("山海长卷_1001-1500章.txt", { exact: true })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName))
    .not.toBe("BODY");

  // 清空名称再一键切到「每文件一本书」，仍可正常提交（不触发隐藏字段校验失效）。
  // 导入完成后回到书架并提示已导入 2 本书。
  await title.fill("");
  await main.getByRole("radio", { name: "每文件一本书", exact: true }).click();
  await expect(title).toHaveCount(0);
  await submit(page, 2).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByText("已导入 2 本书", { exact: true })).toBeVisible();
  const importedIds = await page.evaluate(() =>
    window.fixture.calls
      .filter((call) => call.command === "local_project_import")
      .map((call) => call.args.request.selectionId),
  );
  expect(importedIds).toEqual(["vol-1", "vol-3"]);

  // 清空队列：释放句柄、清掉手动书名草稿并把焦点放回「选择 TXT 文件」。
  await page.goto("/?fixture=desktop&onboardingCompleted=1");
  await page.evaluate(
    (files) => {
      window.fixture.selectedFiles = files;
    },
    [sample("a", "gb18030"), sample("b", "gb18030")],
  );
  await page.getByRole("button", { name: "导入小说", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/import");
  await importPage(page)
    .getByRole("button", { name: "选择 TXT 文件", exact: true })
    .click();
  await importPage(page)
    .getByRole("textbox", { name: "书名", exact: true })
    .fill("旧手动书名");
  await importPage(page).getByRole("button", { name: "清空", exact: true }).click();
  await expect(importPage(page).getByText("拖放 TXT 到此处")).toBeVisible();
  expect(await calls(page, "local_source_release")).toBe(2);
  await expect(
    importPage(page).getByRole("button", { name: "选择 TXT 文件", exact: true }),
  ).toBeFocused();
  // 清空后再选入单个无乱码 TXT，应自动填入新文件名（不沿用旧手动书名），确认后按新书名建书。
  await page.evaluate(() => {
    window.fixture.selectedFiles = [
      {
        id: "fresh-single",
        filename: "新书名.txt",
        encoding: "gb18030",
        bytes: 512,
        samples: ["第一章", "正文正常。", "完。"],
      },
    ];
  });
  await importPage(page)
    .getByRole("button", { name: "选择 TXT 文件", exact: true })
    .click();
  await expect(
    importPage(page).getByRole("textbox", { name: "书名", exact: true }),
  ).toHaveValue("新书名");
  await submit(page, 1).click();
  await page.waitForURL("**/project/created-project**");
  const createdTitles = await page.evaluate(() =>
    window.fixture.calls
      .filter((call) => call.command === "local_project_create")
      .map((call) => call.args.title),
  );
  expect(createdTitles).toEqual(["新书名"]);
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

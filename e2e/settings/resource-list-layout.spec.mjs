import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

const base = "http://localhost:1437";
const MODELS = "/models?fixture=desktop&designAvailability=1";
const PRESET = "/voices?fixture=desktop&manyPresetVoices=1";
const MINE = "/voices?fixture=desktop&manyVoices=1&library=library";
const exact = (page, label) => page.getByText(label, { exact: true });

// 四处列表的骨架几何：工具栏、列表区、底栏共用同一内容列，搜索贴左、视图切换贴右。
const frame = (page) => page.evaluate(() => {
  const box = (element) => {
    if (!element) return null;
    const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
    return { x, y, width, height, right, bottom };
  };
  const find = (selector) => document.querySelector(selector);
  const toolbar = find('[data-slot="list-toolbar"]');
  const footer = find('[data-slot="list-pagination"]');
  const pager = footer?.querySelector("nav");
  const shell = find('[data-slot="list-table"], [data-slot="list-cards"]');
  const fits = (element) => element.scrollWidth <= element.clientWidth + 1;
  const style = getComputedStyle(shell);
  return {
    toolbar: box(toolbar),
    shell: box(shell),
    footer: box(footer),
    pager: box(pager),
    search: box(find('[data-slot="list-toolbar"] input[type="search"]')),
    toggle: box(find('[data-slot="list-toolbar"] [data-slot="toggle-group"]')),
    toolbarFits: fits(toolbar),
    footerFits: fits(footer),
    radius: style.borderTopLeftRadius,
    border: style.borderTopWidth,
    background: style.backgroundColor,
  };
});
const fits = (page, selector) => page.locator(selector).first().evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const cardColumns = (page) => page.locator('[data-slot="list-cards"] ul').evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length);

test("resource lists share one frame", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  try {
    const frames = {};
    const capture = async (name) => {
      await page.locator('[data-slot="list-pagination"]').waitFor();
      frames[name] = await frame(page);
    };
    await page.goto(base + MODELS);
    await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
    await capture("speech");
    await page.getByRole("tab", { name: "音色设计" }).click();
    await page.getByRole("button", { name: /Qwen Voice Design/ }).waitFor();
    await capture("design");
    await page.goto(base + PRESET);
    await page.getByRole("button", { name: "表格视图", exact: true }).click();
    await page.getByRole("button", { name: /^打开音色「公开音色 0」/ }).waitFor();
    await capture("preset");
    await page.getByRole("tab", { name: "音色库" }).click();
    await page.getByRole("button", { name: "查看音色「山风」", exact: true }).waitFor();
    await capture("mine");

    assert.deepEqual(Object.keys(frames).sort(), ["design", "mine", "preset", "speech"]);
    for (const [name, current] of Object.entries(frames)) {
      for (const key of ["toolbar", "shell", "footer", "search", "toggle"]) assert.ok(current[key], `${name}: ${key} is rendered`);
      for (const edge of [current.shell, current.footer]) {
        assert.ok(Math.abs(edge.x - current.toolbar.x) <= 1, `${name}: left edges line up`);
        assert.ok(Math.abs(edge.right - current.toolbar.right) <= 1, `${name}: right edges line up`);
      }
      assert.ok(current.toolbar.bottom <= current.shell.y + 1, `${name}: the list follows the toolbar`);
      assert.ok(current.shell.bottom <= current.footer.y + 1, `${name}: the footer follows the list`);
      assert.ok(current.footer.bottom <= 680, `${name}: the footer stays inside the window`);
      assert.ok(Math.abs(current.search.x - current.toolbar.x) <= 1, `${name}: search sits at the left`);
      assert.ok(Math.abs(current.toggle.right - current.toolbar.right) <= 1, `${name}: view toggle sits at the right`);
      assert.ok(current.toolbarFits && current.footerFits, `${name}: toolbar and footer do not overflow`);
      if (current.pager)
        assert.ok(Math.abs(current.pager.right - current.toggle.right) <= 1, `${name}: the pager sits flush with the view toggle`);
    }
    for (const key of ["radius", "border", "background"]) {
      const values = Object.values(frames).map((current) => current[key]);
      assert.equal(new Set(values).size, 1, `${key} is identical across the four lists: ${values.join(" / ")}`);
    }
    console.log("PASS the four resource lists share one frame");
  } finally {
    await browser.close();
  }
});

test("resource list pagination keeps both ends reachable and resets on filters", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  try {
    // 三条：只留计数，不出现翻页与每页行数。
    await page.goto(base + MINE);
    await page.getByRole("button", { name: "查看音色「山风」", exact: true }).waitFor();
    assert.equal(await page.getByRole("navigation", { name: "音色库列表的分页导航" }).count(), 0);
    assert.equal(await page.getByRole("combobox", { name: "每页行数" }).count(), 0);
    assert.equal(await exact(page, "共 3 项").count(), 1);

    await page.goto(base + PRESET);
    await page.getByRole("button", { name: "表格视图", exact: true }).click();
    const nav = page.getByRole("navigation", { name: "预置音色列表的分页导航" });
    await nav.waitFor();
    const pageButton = (number) => nav.getByRole("button", { name: `第 ${number} 页`, exact: true });
    const scroller = page.locator('[data-slot="list-table"] > div').first();
    const voice = (index) => page.getByRole("button", { name: new RegExp(`^打开音色「公开音色 ${index}」`) });
    const buttons = () => nav.getByRole("button").allTextContents();
    assert.deepEqual(await buttons(), ["上一页", "1", "2", "8", "下一页"]);
    assert.equal(await nav.locator('[data-slot="pagination-ellipsis"]').count(), 1);
    assert.equal(await pageButton(1).getAttribute("aria-current"), "page");
    assert.equal(await nav.getByRole("button", { name: "上一页" }).isDisabled(), true);
    assert.equal(await exact(page, "第 1–20 项，共 150 项").count(), 1);

    // 末页：从首页一次可达；范围随之更新；下一页禁用；其他页不渲染。
    await pageButton(8).click();
    await voice(140).waitFor();
    assert.equal(await pageButton(8).getAttribute("aria-current"), "page");
    assert.equal(await nav.getByRole("button", { name: "下一页" }).isDisabled(), true);
    assert.equal(await nav.getByRole("button", { name: "上一页" }).isEnabled(), true);
    assert.equal(await exact(page, "第 141–150 项，共 150 项").count(), 1);
    assert.equal(await voice(0).count(), 0);

    // 翻页后滚动归零；粘性表头保持贴顶。
    await pageButton(1).click();
    await voice(0).waitFor();
    await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    assert.ok((await scroller.evaluate((element) => element.scrollTop)) > 100);
    await pageButton(2).click();
    await voice(20).waitFor();
    assert.equal(await scroller.evaluate((element) => element.scrollTop), 0, "a new page starts scrolled to the top");
    await scroller.evaluate((element) => { element.scrollTop = 240; });
    assert.equal(await page.evaluate(() => {
      const head = document.querySelector("[data-slot=table-head]").getBoundingClientRect();
      const shell = document.querySelector("[data-slot=list-table]").getBoundingClientRect();
      return Math.abs(head.top - shell.top) <= 1;
    }), true, "the header stays stuck to the top of the list");

    // 每页行数：向上展开，页数与范围随之变化。
    const perPage = page.getByRole("combobox", { name: "每页行数" });
    await perPage.click();
    const listbox = page.getByRole("listbox");
    await listbox.waitFor();
    const menu = await listbox.boundingBox();
    assert.ok(menu.y + menu.height <= (await perPage.boundingBox()).y + 1, "the row-count menu opens upward");
    await page.getByRole("option", { name: "50", exact: true }).click();
    await exact(page, "第 1–50 项，共 150 项").waitFor();
    assert.deepEqual(await buttons(), ["上一页", "1", "2", "3", "下一页"]);
    await perPage.click();
    await page.getByRole("option", { name: "100", exact: true }).click();
    await exact(page, "第 1–100 项，共 150 项").waitFor();
    assert.deepEqual(await buttons(), ["上一页", "1", "2", "下一页"]);
    await perPage.click();
    await page.getByRole("option", { name: "20", exact: true }).click();
    await exact(page, "第 1–20 项，共 150 项").waitFor();

    // 筛选：过滤后回到第一页；只剩一页时收起翻页；清除后仍停在第一页。
    await pageButton(2).click();
    await voice(20).waitFor();
    await pageButton(3).click();
    await voice(40).waitFor();
    const search = page.getByRole("searchbox", { name: "搜索预置音色" });
    await search.fill("语调平稳");
    await exact(page, "男声，中低音，语调平稳").first().waitFor();
    assert.equal(await nav.count(), 0);
    await page.getByRole("button", { name: "卡片视图", exact: true }).click();
    const card = page.locator('[data-slot="list-card"]').filter({ hasText: "语调平稳" });
    const title = await card.locator('[data-slot="item-title"]').boundingBox();
    const play = await card.getByRole("button", { name: /^快捷试听音色/ }).boundingBox();
    assert.ok(title.y + title.height <= play.y, "preset titles stay cleanly above footer audition controls");
    await page.getByRole("button", { name: "表格视图", exact: true }).click();
    await search.fill("公开音色 7");
    await exact(page, "共 11 项").waitFor();
    assert.equal(await nav.count(), 0);
    await search.fill("");
    await nav.waitFor();
    assert.equal(await pageButton(1).getAttribute("aria-current"), "page");
    assert.equal(await exact(page, "第 1–20 项，共 150 项").count(), 1);
    console.log("PASS pagination reaches both ends, opens upward and resets after filters");
  } finally {
    await browser.close();
  }
});

test("resource list pagination sits flush with the right edge", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const geometry = () => page.evaluate(() => {
    const rect = (element) => {
      const { x, y, right, bottom } = element.getBoundingClientRect();
      return { x, y, right, bottom };
    };
    const footer = document.querySelector('[data-slot="list-pagination"]');
    return {
      footer: rect(footer),
      count: rect(footer.firstElementChild),
      pager: rect(footer.querySelector("nav")),
      toolbar: rect(document.querySelector('[data-slot="list-toolbar"]')),
      fits: footer.scrollWidth <= footer.clientWidth + 1,
    };
  });
  // 页码贴齐内容列右缘，与视图切换同一条边；与计数同行时不重叠，放不下时整组换行。
  const check = async (label) => {
    const current = await geometry();
    assert.ok(Math.abs(current.pager.right - current.toolbar.right) <= 1, `${label}: the pager's right edge is the toolbar's right edge ${JSON.stringify(current)}`);
    assert.ok(current.fits, `${label}: the footer does not overflow`);
    const sameLine = current.count.bottom > current.pager.y + 1;
    if (sameLine) assert.ok(current.count.right <= current.pager.x, `${label}: the count stays clear of the pager`);
    assert.ok(current.footer.bottom <= 900, `${label}: the footer stays inside the window`);
  };
  try {
    await page.goto(base + PRESET);
    await page.getByRole("button", { name: "表格视图", exact: true }).click();
    const nav = page.getByRole("navigation", { name: "预置音色列表的分页导航" });
    await nav.waitFor();
    await check("first page");
    // 中间页的页码最多：1 … 4 5 6 … 8。从首页逐页走到第 5 页（每次只露出相邻一页）。
    for (const number of [2, 3, 4, 5])
      await nav.getByRole("button", { name: `第 ${number} 页`, exact: true }).click();
    await page.getByRole("button", { name: /^打开音色「公开音色 80」/ }).waitFor();
    assert.equal(
      (await nav.getByRole("button").allTextContents()).join(" "),
      "上一页 1 4 5 6 8 下一页",
      "the middle page shows both ends, the current page and its neighbours",
    );
    for (const width of [1440, 1024, 800, 560, 520]) {
      await page.setViewportSize({ width, height: 900 });
      await check(`table at ${width}`);
    }
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.getByRole("button", { name: "卡片视图", exact: true }).click();
    await page.locator('[data-slot="list-card-open"]').first().waitFor();
    await check("cards at 1024");
    console.log("PASS the pager sits flush with the right edge in both views and at every width");
  } finally {
    await browser.close();
  }
});

test("resource list view toggle switches on one click and keeps the choice", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  try {
    const tableButton = () => page.getByRole("button", { name: "表格视图", exact: true });
    const cardsButton = () => page.getByRole("button", { name: "卡片视图", exact: true });
    const table = () => page.locator('[data-slot="list-table"]');
    const cards = () => page.locator('[data-slot="list-cards"]');
    await page.goto(base + MODELS);
    await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
    assert.equal(await page.locator('[data-slot="toggle-group"]').count(), 1, "a page has one view toggle");
    assert.equal(await page.getByRole("menuitemradio").count(), 0);
    assert.equal(await tableButton().getAttribute("aria-pressed"), "true");
    assert.equal(await cardsButton().getAttribute("aria-pressed"), "false");

    await cardsButton().click();
    await cards().waitFor();
    assert.equal(await table().count(), 0);
    assert.equal(await cardsButton().getAttribute("aria-pressed"), "true");
    // 键盘：聚焦另一项后回车切换。
    await tableButton().focus();
    await page.keyboard.press("Enter");
    await table().waitFor();
    assert.equal(await tableButton().getAttribute("aria-pressed"), "true");

    // 偏好跨分类保留；两页各记各的；会话内跨页面往返保留。
    await cardsButton().click();
    await page.getByRole("tab", { name: "音色设计" }).click();
    await cards().waitFor();
    await page.getByRole("link", { name: "音色中心", exact: true }).click();
    await page.getByRole("heading", { name: "音色中心", exact: true }).waitFor();
    await cards().waitFor();
    assert.equal(await cardsButton().getAttribute("aria-pressed"), "true", "voices start in card view");
    await tableButton().click();
    await table().waitFor();
    await page.getByRole("tab", { name: "音色库" }).click();
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await page.getByRole("checkbox", { name: "选择音色「山风」", exact: true }).waitFor();
    assert.equal(await table().count(), 1, "the view choice carries over to the other library");
    await page.getByRole("link", { name: "模型中心", exact: true }).click();
    await page.locator('[data-slot="list-card-open"][aria-label="Kokoro"]').waitFor();
    assert.equal(await cardsButton().getAttribute("aria-pressed"), "true", "the model page remembers its own choice");

    // 整卡是唯一的打开入口：点卡片只打开一个详情。
    await page.locator('[data-slot="list-card-open"][aria-label="Kokoro"]').click();
    await page.getByRole("dialog").waitFor();
    assert.equal(await page.getByRole("dialog").count(), 1);
    console.log("PASS the view toggle switches on one click and the choice persists");
  } finally {
    await browser.close();
  }
});

test("resource lists align numbers to the right and grade resource states", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(base + "/models?fixture=desktop");
    await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
    // 合成状态谱：就绪、下载中、未下载、部分、暂停、失败、准备中。
    const capabilities = (list) => ({ preset: list.includes("preset"), reference_cloning: list.includes("clone"), style: list.includes("style") });
    const model = (backend, name, resource, voices, list) => ({ backend, model: backend, name, purpose: "speech", design: null, compiled_devices: ["Cpu"], available_devices: ["Cpu"], default_voice: "x", voice_catalog: [], capabilities: capabilities(list), voices, resource, unavailable_reason: null });
    await page.evaluate((entries) => { window.fixture.modelChannel.onmessage({ type: "snapshot", entries, updates: [] }); }, [
      model("kokoro", "Kokoro", "Ready", 110, ["preset"]),
      model("qwen", "Qwen3-TTS 12Hz", { Downloading: { downloaded_bytes: 21e9, total_bytes: 62e9, current_file: "weights/" + "part-".repeat(40) + "model.safetensors", bytes_per_second: 23.6e6, remaining_seconds: 1745, stalled: false } }, 16, ["preset", "clone", "style"]),
      model("indextts", "IndexTTS 1.9", { Missing: { missing_bytes: 9.4e9 } }, 0, ["clone"]),
      model("cosyvoice3", "CosyVoice 3", { Partial: { ready: 3, total: 7, missing_bytes: 4.1e9 } }, 148, ["preset", "clone"]),
      model("moss", "MOSS-TTSD", { Paused: { downloaded_bytes: 3.3e9, total_bytes: 8.9e9, current_file: "model.safetensors" } }, 0, ["clone", "style"]),
      model("voxcpm", "VoxCPM 0.5B", { Failed: { error: "Network", missing_bytes: 3.2e9 } }, 0, ["clone"]),
      model("omnivoice", "OmniVoice", { Preparing: { phase: "Converting", component: "tokenizer.json", completed: 3, total: 8 } }, 0, ["preset"]),
    ]);
    await page.getByRole("button", { name: "OmniVoice", exact: true }).waitFor();
    const row = (name) => page.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
    const countIndex = (await page.locator('[data-slot="list-table"] thead th').allTextContents()).indexOf("音色");
    assert.equal(await page.locator('[data-slot="list-table"] thead th').nth(countIndex).evaluate((cell) => getComputedStyle(cell).textAlign), "right");
    for (const [name, expected] of [["Kokoro", "110"], ["Qwen3-TTS 12Hz", "16"], ["CosyVoice 3", "148"]]) {
      const cell = row(name).locator("td").nth(countIndex);
      assert.equal(await cell.innerText(), expected);
      assert.equal(await cell.evaluate((element) => getComputedStyle(element).textAlign), "right");
      assert.ok((await cell.evaluate((element) => getComputedStyle(element).fontVariantNumeric)).includes("tabular-nums"));
    }
    // 没有预置音色能力的模型不显示「0」，用占位符。
    assert.equal(await row("IndexTTS 1.9").locator("td").nth(countIndex).innerText(), "—");

    // 统一使用 StatusIndicator 以图标与语义色区分状态；进度单独使用圆环。
    const stateOf = (name) => row(name).locator("td").nth(-2).evaluate((cell) => {
      const indicator = cell.querySelector("[data-slot=status-indicator]");
      return { tone: indicator?.getAttribute("data-tone") ?? null, text: indicator?.textContent.trim() ?? "" };
    });
    assert.deepEqual(await stateOf("Kokoro"), { tone: "success", text: "已就绪" });
    assert.deepEqual(await stateOf("IndexTTS 1.9"), { tone: "idle", text: "未下载" });
    assert.deepEqual(await stateOf("CosyVoice 3"), { tone: "warning", text: "部分就绪" });
    assert.deepEqual(await stateOf("VoxCPM 0.5B"), { tone: "error", text: "网络失败" });
    for (const [name, phase, value, max, text] of [
      ["Qwen3-TTS 12Hz", "下载中", 21e9, 62e9, "33.9%"],
      ["OmniVoice", "转换中", 3, 8, "37.5%"],
      ["MOSS-TTSD", "已暂停", 3.3e9, 8.9e9, "37.1%"],
    ]) {
      const current = row(name);
      const ring = current.getByRole("progressbar", { name: name + " · " + phase });
      await ring.waitFor();
      assert.equal(await ring.getAttribute("data-slot"), "circular-progress");
      assert.equal(await ring.getAttribute("aria-valuenow"), String(value));
      assert.equal(await ring.getAttribute("aria-valuemax"), String(max));
      assert.equal(await ring.getAttribute("aria-valuetext"), text);
      assert.equal(await ring.getAttribute("data-paused"), phase === "已暂停" ? "true" : null);
      assert.equal(await current.evaluate(el => getComputedStyle(el).backgroundImage), "none");
      assert.equal(await current.locator("[data-slot=task-ring]").getByText(text, {exact:true}).count(), 1);
    }
    assert.ok((await row("Qwen3-TTS 12Hz").innerText()).includes("23.6 MB/s"));
    assert.equal(await row("Kokoro").getByRole("progressbar").count(), 0);

    // 同一阶段在有足够空间的详情与卡片中使用条形进度。
    await row("Qwen3-TTS 12Hz").getByRole("button", { name: "Qwen3-TTS 12Hz", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("progressbar").getAttribute("data-slot"), "progress");
    assert.equal(await dialog.getByRole("progressbar").getAttribute("aria-valuetext"), "33.9%");
    assert.ok((await dialog.innerText()).includes("model.safetensors"));
    const filename = dialog.locator('[title$="model.safetensors"]');
    assert.ok(await filename.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"));
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "卡片视图", exact: true }).click();
    const card = (name) => page.locator('[data-slot="list-card"]').filter({ has: page.locator(`[data-slot="list-card-open"][aria-label="${name}"]`) });
    assert.equal(await card("Qwen3-TTS 12Hz").getByRole("progressbar").getAttribute("data-slot"), "progress");
    assert.equal(await card("Qwen3-TTS 12Hz").getByRole("progressbar").getAttribute("aria-valuetext"), "33.9%");
    assert.equal(await card("VoxCPM 0.5B").locator("[data-slot=status-indicator]").getAttribute("data-tone"), "error");
    assert.equal(await card("Kokoro").locator("[data-slot=status-indicator]").getAttribute("data-tone"), "success");
    assert.equal(await card("IndexTTS 1.9").getByText("0 个音色", { exact: true }).count(), 0, "cards omit a meaningless zero count");
    console.log("PASS numbers align right and resource states are graded the same way in rows, cards and details");
  } finally {
    await browser.close();
  }
});

test("long resource lists scroll inside the list area and keep the footer in view", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  try {
    await page.goto(base + "/models?fixture=desktop");
    await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
    await page.evaluate(() => {
      const entries = Array.from({ length: 25 }, (_, index) => ({ backend: "kokoro", model: `m${index}`, name: `Model ${index}`, purpose: "speech", design: null, compiled_devices: ["Cpu"], available_devices: ["Cpu"], default_voice: "x", voice_catalog: [], capabilities: { preset: true, reference_cloning: false, style: false }, voices: index, resource: "Ready", unavailable_reason: null }));
      window.fixture.modelChannel.onmessage({ type: "snapshot", entries, updates: [] });
    });
    await page.getByRole("button", { name: "Model 19", exact: true }).waitFor();
    const geometry = () => page.evaluate(() => {
      const box = (selector) => {
        const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
        return { top, bottom };
      };
      const scroller = document.querySelector('[data-slot="list-table"] > div, [data-slot="list-cards"] ul');
      return {
        shell: box('[data-slot="list-table"], [data-slot="list-cards"]'),
        footer: box('[data-slot="list-pagination"]'),
        innerHeight,
        scrollable: scroller.scrollHeight > scroller.clientHeight,
        pageScrollable: document.documentElement.scrollHeight > innerHeight,
      };
    });
    const check = async (label) => {
      const current = await geometry();
      assert.ok(current.scrollable, `${label}: the list scrolls inside the list area`);
      assert.ok(current.shell.bottom <= current.footer.top + 1, `${label}: the footer follows the list: ${JSON.stringify(current)}`);
      assert.ok(current.footer.bottom <= current.innerHeight, `${label}: the footer stays in view: ${JSON.stringify(current)}`);
      assert.equal(current.pageScrollable, false, `${label}: the page itself does not scroll`);
    };
    await check("table");
    await page.getByRole("button", { name: "卡片视图", exact: true }).click();
    await page.locator('[data-slot="list-cards"]').waitFor();
    await check("cards");
    console.log("PASS long resource lists scroll inside the list area and keep the footer in view");
  } finally {
    await browser.close();
  }
});

test("resource list selection reports one count and marks the header checkbox indeterminate", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  try {
    await page.goto(base + MINE);
    await page.getByRole("button", { name: "表格视图", exact: true }).click();
    await page.getByRole("button", { name: "选择", exact: true }).click();
    const header = page.getByRole("checkbox", { name: "选择本页全部音色" });
    const first = page.getByRole("checkbox", { name: "选择音色「海潮」", exact: true });
    await first.waitFor();
    assert.equal(await header.getAttribute("aria-checked"), "false");
    await first.click();
    assert.equal(await exact(page, "已选择 1 个音色").count(), 1, "the selected count appears once");
    assert.equal(await header.getAttribute("aria-checked"), "mixed");
    assert.equal(await page.getByRole("dialog").count(), 0, "ticking a checkbox does not open the row");
    assert.equal(await page.locator('[data-slot="voice-inspector"]').count(), 0, "ticking a checkbox does not open the inspector");
    await header.click();
    assert.equal(await exact(page, "已选择 3 个音色").count(), 1);
    assert.equal(await header.getAttribute("aria-checked"), "true");
    await page.getByRole("button", { name: "取消全选", exact: true }).click();
    assert.equal(await page.getByText("已选择", { exact: false }).count(), 0);

    // 卡片视图：勾选框在整卡按钮之上，计数仍只有一处，没有表头勾选框。
    await page.getByRole("button", { name: "卡片视图", exact: true }).click();
    await page.locator('[data-slot="list-card-open"]').first().waitFor();
    await first.click();
    assert.equal(await exact(page, "已选择 1 个音色").count(), 1);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await page.locator('[data-slot="voice-inspector"]').count(), 0);
    assert.equal(await page.getByRole("checkbox", { name: "选择本页全部音色" }).count(), 0);
    await page.getByRole("button", { name: "导出所选音色", exact: true }).waitFor();
    console.log("PASS selection reports one count and an indeterminate header checkbox");
  } finally {
    await browser.close();
  }
});

test("resource lists fit zh and en in light and dark at 1024 and 520 wide", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) {
      const en = locale === "en";
      const label = `${locale}/${theme}`;
      const suffix = `&locale=${locale}&theme=${theme}`;
      const nav = () => page.getByRole("navigation", { name: en ? "Included voices pagination" : "预置音色列表的分页导航" });
      const designTab = () => page.getByRole("tab", { name: en ? "Voice design" : "音色设计" });
      const presetRows = () => page.locator('[data-slot="list-table"] tbody tr');

      await page.goto(base + PRESET + suffix);
      await page.getByRole("button", { name: en ? "Table view" : "表格视图", exact: true }).click();
      await presetRows().first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), theme === "dark");
      assert.equal(await nav().count(), 1);
      assert.equal(await exact(page, en ? "1–20 of 150 items" : "第 1–20 项，共 150 项").isVisible(), true);
      assert.equal(await noOverflow(page), true, `${label}: no horizontal overflow at 1024`);

      await page.getByRole("tab", { name: en ? "Voice Library" : "音色库" }).click();
      await page.getByRole("button", { name: en ? "Select" : "选择", exact: true }).click();
      // 勾选框的无障碍名称随语言变化，这里按结构定位。
      await page.locator('[data-slot="table-body"] [data-slot="checkbox"]').first().click();
      assert.equal(await exact(page, en ? "1 voice selected" : "已选择 1 个音色").count(), 1);
      assert.equal(await noOverflow(page), true, `${label}: my voices fit`);

      await page.goto(base + MODELS + suffix);
      await page.getByRole("button", { name: "Kokoro", exact: true }).waitFor();
      assert.equal(await exact(page, en ? "1 item" : "共 1 项").count(), 1, `${label}: a single item reads as singular`);
      await designTab().click();
      await page.getByRole("button", { name: /Qwen Voice Design/ }).waitFor();
      assert.equal(await exact(page, en ? "2 items" : "共 2 项").count(), 1);
      assert.equal(await noOverflow(page), true, `${label}: design engines fit`);

      // 520：次要列收起，范围文字让位给总数，页码与视图切换仍可用。
      await page.setViewportSize({ width: 520, height: 680 });
      assert.equal(await designTab().isVisible(), true);
      assert.equal(await noOverflow(page), true, `${label}: no horizontal overflow at 520`);
      await page.goto(base + PRESET + suffix);
      await page.getByRole("button", { name: en ? "Table view" : "表格视图", exact: true }).click();
      await presetRows().first().waitFor();
      await nav().waitFor();
      assert.equal(await noOverflow(page), true, `${label}: preset voices fit at 520`);
      assert.equal(await fits(page, '[data-slot="list-pagination"]'), true, `${label}: the footer fits at 520`);
      assert.equal(await fits(page, '[data-slot="list-toolbar"]'), true, `${label}: the toolbar fits at 520`);
      const range = exact(page, en ? "1–20 of 150 items" : "第 1–20 项，共 150 项");
      assert.equal(await range.evaluate((node) => node.closest('[aria-live="polite"]') !== null && node.offsetWidth === 1 && getComputedStyle(node).display !== "none"), true, `${label}: narrow range remains available to screen readers`);
      assert.equal(await exact(page, en ? "150 items" : "共 150 项").isVisible(), true);
      assert.equal(await nav().getByRole("button", { name: en ? "Page 8" : "第 8 页", exact: true }).isVisible(), true);
      await page.getByRole("button", { name: en ? "Card view" : "卡片视图", exact: true }).click();
      await page.locator('[data-slot="list-cards"]').waitFor();
      assert.equal(await cardColumns(page), 1, `${label}: cards stack into one column`);
      assert.equal(await noOverflow(page), true, `${label}: cards fit at 520`);
      await page.setViewportSize({ width: 1024, height: 680 });
    }
    assert.deepEqual(errors, []);
    console.log("PASS resource lists fit zh and en in light and dark at 1024 and 520 wide");
  } finally {
    await browser.close();
  }
});

test("wide desktop keeps page headers aligned with full-width content across library pages", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1360, height: 800 } });
  try {
    const headerAndBody = () => page.evaluate(() => {
      const box = (element) => {
        if (!element) return null;
        const { x, right } = element.getBoundingClientRect();
        return { x, right };
      };
      const header = document.querySelector('[data-slot="page-heading"]');
      const style = header ? getComputedStyle(header) : null;
      const headerBox = header ? header.getBoundingClientRect() : null;
      const innerLeft = headerBox && style ? headerBox.left + parseFloat(style.paddingLeft) : null;
      const innerRight = headerBox && style ? headerBox.right - parseFloat(style.paddingRight) : null;
      const firstNav = header?.querySelector('[data-slot="tabs-list"], a, h1:not(.sr-only)');
      const toolbar = document.querySelector('[data-slot="list-toolbar"]');
      const shell = document.querySelector('[data-slot="list-table"], [data-slot="list-cards"]');
      const footer = document.querySelector('[data-slot="list-pagination"]');
      return {
        innerLeft,
        innerRight,
        nav: box(firstNav),
        toolbar: box(toolbar),
        shell: box(shell),
        footer: box(footer),
      };
    });

    for (const [label, path, waitSelector] of [
      ["models", MODELS, 'button:has-text("Kokoro")'],
      ["voices", PRESET, 'button[aria-label^="打开音色「公开音色 0」"]'],
    ]) {
      await page.goto(base + path);
      await page.locator(waitSelector).first().waitFor();
      const m = await headerAndBody();
      assert.ok(Math.abs(m.nav.x - m.innerLeft) <= 1, `${label}: header tabs sit flush on left edge`);
      assert.ok(Math.abs(m.toolbar.x - m.innerLeft) <= 1, `${label}: toolbar aligns with header left edge`);
      assert.ok(Math.abs(m.shell.x - m.innerLeft) <= 1, `${label}: list aligns with header left edge`);
      assert.ok(Math.abs(m.toolbar.right - m.innerRight) <= 1, `${label}: toolbar aligns with header right edge`);
      assert.ok(Math.abs(m.shell.right - m.innerRight) <= 1, `${label}: list aligns with header right edge`);
      assert.ok(Math.abs(m.footer.right - m.innerRight) <= 1, `${label}: footer aligns with header right edge`);
    }

    // 书架与页头共享左右内距。
    await page.goto(`${base}/?fixture=desktop&onboardingCompleted=1`);
    await page.locator('[data-slot="page-heading"] h1').waitFor();
    const shelf = await page.evaluate(() => {
      const header = document.querySelector('[data-slot="page-heading"]');
      const body = header?.nextElementSibling?.firstElementChild;
      const hs = getComputedStyle(header);
      const bs = getComputedStyle(body);
      const hb = header.getBoundingClientRect();
      const bb = body.getBoundingClientRect();
      return {
        headerInnerLeft: hb.left + parseFloat(hs.paddingLeft),
        headerInnerRight: hb.right - parseFloat(hs.paddingRight),
        bodyInnerLeft: bb.left + parseFloat(bs.paddingLeft),
        bodyInnerRight: bb.right - parseFloat(bs.paddingRight),
      };
    });
    assert.ok(Math.abs(shelf.bodyInnerLeft - shelf.headerInnerLeft) <= 1, "bookshelf left aligns with header");
    assert.ok(Math.abs(shelf.bodyInnerRight - shelf.headerInnerRight) <= 1, "bookshelf right aligns with header");

    // 分栏达到最大宽度后居中，仍保留页头内距。分隔线必须贯穿页头以下的工作区。
    await page.goto(`${base}/voices/design?fixture=desktop`);
    const columns = page.locator('[data-slot="voice-creation-columns"]');
    const back = page.locator('[data-slot="page-heading"]').getByRole("link", { name: "音色中心", exact: true });
    for (const title of ["文字设计", "音色克隆"]) {
      if (title === "音色克隆") {
        await back.click();
        await page.getByRole("link", { name: title, exact: true }).click();
        await page.getByRole("button", { name: "导入音频", exact: true }).click();
      }
      await page.getByRole("heading", { name: title, level: 1, exact: true }).waitFor();
      await back.waitFor();
      await columns.waitFor();
      for (const width of [1360, 1120]) {
        await page.setViewportSize({ width, height: 800 });
        const layout = await columns.evaluate(grid => {
          const main = grid.closest("main");
          const header = main.querySelector('[data-slot="page-heading"]');
          const hs = getComputedStyle(header);
          const gs = getComputedStyle(grid);
          const hb = header.getBoundingClientRect();
          const gb = grid.getBoundingClientRect();
          const [left, right] = grid.children;
          const divider = right.getBoundingClientRect();
          const inset = Math.max(0, (hb.width - parseFloat(gs.maxWidth)) / 2);
          return {
            leftGap: gb.left + parseFloat(gs.paddingLeft) - hb.left - parseFloat(hs.paddingLeft),
            rightGap: hb.right - parseFloat(hs.paddingRight) - gb.right + parseFloat(gs.paddingRight),
            inset,
            topGap: divider.top - hb.bottom,
            bottomGap: main.getBoundingClientRect().bottom - divider.bottom,
            border: parseFloat(getComputedStyle(right).borderLeftWidth),
            scroll: [left, right].map(column => getComputedStyle(column).overflowY),
          };
        });
        const label = `${title} at ${width}px`;
        assert.ok(Math.abs(layout.leftGap - layout.inset) <= 1, `${label}: left alignment`);
        assert.ok(Math.abs(layout.rightGap - layout.inset) <= 1, `${label}: right alignment`);
        assert.ok(layout.border > 0, `${label}: visible divider`);
        assert.ok(Math.abs(layout.topGap) <= 1, `${label}: divider starts at header`);
        assert.ok(Math.abs(layout.bottomGap) <= 1, `${label}: divider reaches bottom`);
        assert.deepEqual(layout.scroll, ["auto", "auto"], `${label}: separate scrolling`);
      }
    }
    console.log("PASS desktop header alignment and full-height design and clone columns");
  } finally {
    await browser.close();
  }
});

test("searching a duplicate preset by ID keeps the visible and accessible distinction", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({viewport:{width:930,height:645}});
  await page.goto("/voices?fixture=desktop&duplicateVoiceNames=1");
  const all = page.getByRole("button",{name:/打开音色「同名声音」/});
  await all.first().waitFor();
  assert.equal(await all.count(), 2);
  const search = page.getByRole("searchbox").first();
  await search.fill("two");
  for (const view of ["表格视图", "卡片视图"]) {
    await page.getByRole("button",{name:view}).click();
    const only = page.getByRole("button",{name:/打开音色「同名声音」.*two/});
    await only.waitFor();
    assert.equal(await all.count(), 1);
    const row = page.locator('[data-slot="list-card"],tr').filter({has:only});
    assert.match(await row.innerText(),/two/);
  }
  await page.close();
});

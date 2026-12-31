import { expect, test } from "@playwright/test";
import { chapterTask, inspectSegment, openRightView } from "../chapter-task.mjs";

const route =
  "/project/fixture-project?fixture=desktop&analysis=1&voiceAudition=1&paragraphAuditions=1";
const second = "第二段里有🪶一根羽毛。";
const jobs = (page) =>
  page.evaluate(() =>
    window.fixture.calls
      .filter((call) => call.command === "start_voice_job")
      .map((call) => call.args.request.text),
  );

test("a long narrator segment uses only the paragraph that was clicked", async ({ page }) => {
  const { lines, panel, generate } = await openParagraphs(page);
  await inspectSegment(page, lines.nth(2));
  const card = panel.locator("[data-slot=chapter-audition]");
  await generate.click();
  await expect.poll(() => jobs(page)).toEqual([second]);
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(second);
  const book = await page.evaluate(()=>window.fixture.calls.find(c=>c.command==="start_voice_job").args.request.book);
  expect(book).toMatchObject({projectId:"fixture-project",mode:"multi_role"});
  expect(book.range.end).toBeGreaterThan(book.range.start);
  await card.getByRole("button",{name:"生成详情"}).click();
  const details=page.getByRole("dialog",{name:"生成详情"});
  await expect(details).toContainText("无需预测");
  await expect(details).toContainText("模型不支持语气指令");
  await expect(details).toContainText("合成耗时");
  await page.keyboard.press("Escape");
  await expect(lines.and(page.locator("[data-selected=true]"))).toHaveCount(1);
  await lines.nth(1).click();
  await expect(card).toHaveCount(0);
  await generate.click();
  await expect.poll(() => jobs(page)).toEqual([second, "阿岚说：“我们走吧。”"]);
  await lines.nth(2).click();
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(second);
  await expect(card).not.toContainText("我们走吧");
});

async function openParagraphs(page, extra = "") {
  await page.goto(route + extra);
  await (await chapterTask(page, "分析本章角色")).click();
  const lines = page.locator('[data-segment-id="shared-narrator"]');
  await expect(lines).toHaveCount(4);
  const panel = page.getByRole("region", { name: "本章声音设置" });
  const generate = panel.getByRole("button", { name: "生成试听", exact: true });
  return { lines, panel, generate };
}

test("keyboard selection, narrow cards and the Unicode limit agree with the submitted text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  const { lines, panel, generate } = await openParagraphs(page, "&theme=dark");
  await lines.nth(3).press("Enter");
  await page.getByRole("button", { name: "片段属性", exact: true }).click();
  await generate.click();
  const expected = "落叶".repeat(249) + "🪶光";
  await expect.poll(() => jobs(page)).toEqual([expected]);
  const card = panel.locator("[data-slot=chapter-audition]");
  const text = card.locator("[data-audition-text]");
  await expect(text).toHaveText(expected);
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(card.getByText(/500/)).toBeVisible();
  const height = () => text.evaluate((n) => n.clientHeight);
  const short = await height();
  await card.getByRole("button", { name: "展开试听文本" }).press("Enter");
  await expect.poll(height).toBeGreaterThan(short);
  await expect
    .poll(() => card.evaluate((n) => n.scrollWidth - n.clientWidth))
    .toBeLessThanOrEqual(1);
  await card.getByRole("button", { name: "收起试听文本" }).press("Space");
  await expect.poll(height).toEqual(short);
});

test("leaving a paragraph cancels a delayed read, including after returning to the same paragraph", async ({
  page,
}) => {
  const { lines, panel, generate } = await openParagraphs(page);
  await inspectSegment(page, lines.nth(2));
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    let delay = true;
    bridge.invoke = async (command, ...args) => {
      if (command === "chapter_analysis_audition_text" && delay) {
        delay = false;
        await new Promise((resolve) => {
          window.resumeExcerpt = resolve;
        });
      }
      return invoke(command, ...args);
    };
  });
  await generate.click();
  await page.waitForFunction(() => !!window.resumeExcerpt);
  await lines.nth(1).click();
  await lines.nth(2).click();
  await expect(generate).toBeEnabled();
  await generate.click();
  await expect.poll(() => jobs(page)).toEqual([second]);
  await page.evaluate(() => window.resumeExcerpt());
  await lines.nth(1).click();
  await generate.click();
  await expect.poll(() => jobs(page)).toEqual([second, "阿岚说：“我们走吧。”"]);
  await expect(panel.locator("[data-audition-text]")).toHaveText("阿岚说：“我们走吧。”");
});

test("an unreadable paragraph never submits sample text and can be retried", async ({ page }) => {
  const { lines, panel, generate } = await openParagraphs(page);
  await inspectSegment(page, lines.nth(2));
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (command, ...args) => {
      if (command === "chapter_analysis_audition_text") {
        bridge.invoke = invoke;
        throw "source_changed";
      }
      return invoke(command, ...args);
    };
  });
  await generate.click();
  await expect(panel.getByRole("alert")).toContainText("无法读取可用于试听的原文");
  await expect(panel.getByRole("alert")).toBeInViewport({ ratio: 1 });
  expect(await jobs(page)).toEqual([]);
  await generate.click();
  await expect.poll(() => jobs(page)).toEqual([second]);
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

async function auditionBookNarrator(page) {
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const book = page.getByRole("dialog", { name: "本书音频设置" });
  await book.getByRole("radio", { name: "单音色旁白" }).check();
  await book.getByRole("button", { name: /试听音色「/ }).click();
  await expect.poll(() => jobs(page)).toEqual([second]);
  await expect(book.locator("[data-audition-text]")).toHaveText(second);
}

test("book narrator auditions use the chosen paragraph without changing the binding", async ({
  page,
}) => {
  const { lines } = await openParagraphs(page, "&audio=1&auditionForm=1");
  await inspectSegment(page, lines.nth(2));
  await auditionBookNarrator(page);
  expect(await page.evaluate(()=>window.fixture.calls.find(c=>c.command==="start_voice_job").args.request.book.mode)).toBe("narrator");
  expect(
    await page.evaluate(() =>
      window.fixture.calls.filter((c) => c.command === "voice_binding_edit"),
    ),
  ).toHaveLength(0);
});

test("casting stays project-wide and carries only the exact source coordinates", async ({
  page,
}) => {
  const { lines } = await openParagraphs(page);
  await inspectSegment(page, lines.nth(2));
  const start = Number(await lines.nth(2).getAttribute("data-source-byte"));
  const end = Number(await lines.nth(3).getAttribute("data-source-byte"));
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("/cast");
  await page.getByRole("option", { name: "推荐绑定音色 /cast" }).click();
  const starts = () =>
    page.evaluate(() =>
      window.fixture.calls
        .filter((call) => call.command === "agent_start")
        .map((call) => call.args.request),
    );
  await expect.poll(async () => (await starts()).at(-1)?.workspaceContext?.action).toBe("cast");
  const request = (await starts()).at(-1);
  expect(request.workspaceContext.chapterId).toBeNull();
  expect(request.workspaceContext.audition).toMatchObject({
    source: {
      projectId: "fixture-project",
      chapterId: "chapter-0",
      sourceId: "source",
      sha256: "a".repeat(64),
    },
    range: { start, end },
  });
  expect(JSON.stringify(request)).not.toContain(second);
  await page.getByRole("treeitem", { name: /第2章 山雨/ }).click();
  await openRightView(page, "assistant");
  await input.fill("/cast");
  await page.getByRole("option", { name: "推荐绑定音色 /cast" }).click();
  await expect.poll(async () => (await starts()).length).toBe(3);
  expect((await starts()).at(-1).workspaceContext.audition).toBeUndefined();
});

test("English audition card stays operable in the narrow inspector", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 660 });
  await page.goto(route + "&locale=en&theme=light");
  await (await chapterTask(page, "Analyze chapter characters")).click();
  await inspectSegment(page, page.locator('[data-segment-id="shared-narrator"]').nth(3));
  const panel = page.getByRole("region", { name: "Chapter voices" });
  await panel.getByRole("button", { name: "Generate audition", exact: true }).click();
  const card = panel.locator("[data-slot=chapter-audition]");
  await expect(panel.getByRole("heading", { name: "Auditions for this paragraph" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Show full audition text" })).toBeEnabled();
  await expect(card.getByRole("slider")).toBeDisabled();
  await expect(card.locator('[data-slot="voice-play-button"]')).toBeEnabled();
  await expect(card.locator('[data-slot="voice-export-button"]')).toBeEnabled();
  expect(
    await card.evaluate((card) => {
      const bounds = card.getBoundingClientRect();
      return [
        ...card.querySelectorAll(
          "button,[role=slider],[data-slot=card-title],[data-slot=card-description]",
        ),
      ].every((n) => {
        const box = n.getBoundingClientRect();
        return box.width > 0 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
      });
    }),
  ).toBe(true);
});

test("a plain paragraph can be auditioned before any character analysis", async ({ page }) => {
  await page.goto(route + "&audio=1&auditionForm=1");
  const line = page.locator('pre[data-source-line="2"]');
  await expect(line.locator("[data-segment-id]")).toHaveCount(0);
  await line.click();
  await expect(line.locator("mark")).toHaveText(second);
  await expect(page.locator('[data-source-actions="line"]')).toHaveCount(0);
  await auditionBookNarrator(page);
  expect(
    await page.evaluate(() => window.fixture.calls.filter((c) => c.command === "agent_start")),
  ).toHaveLength(0);
});

test("new results stay within the short inspector through the transition to playback", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  const { lines, panel, generate } = await openParagraphs(page, "&queuedAuditions=1");
  await inspectSegment(page, lines.nth(3));
  const card = panel.locator('[data-slot="chapter-audition"]');
  const reader = page.locator('[data-slot="source-scroll"]');
  const top = await reader.evaluate((n) => n.scrollTop);
  await generate.click();
  await expect(card.getByRole("button", { name: "取消任务" })).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.fixture.finishAudition(1));
  await expect(card.getByRole("button", { name: "播放结果" })).toBeInViewport({ ratio: 1 });
  expect(await reader.evaluate((n) => n.scrollTop)).toBe(top);
  const scroll = await card.evaluateHandle((card) => {
    let n = card.parentElement;
    while (n && !["scroll", "auto"].includes(getComputedStyle(n).overflowY)) n = n.parentElement;
    return n;
  });
  await scroll.evaluate((n) => {
    n.scrollTop = 0;
  });
  await lines.nth(2).click();
  await lines.nth(3).click();
  await expect(card.getByRole("button", { name: "播放结果" })).toBeAttached();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await scroll.evaluate((n) => n.scrollTop)).toBe(0);
});

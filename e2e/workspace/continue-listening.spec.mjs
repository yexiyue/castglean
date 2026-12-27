import { expect, test } from "@playwright/test";

async function openShelf(page, boundary = null, update = false) {
  await page.goto("/models?fixture=desktop&audio=1&onboardingCompleted=1" + (update ? "&updateFixture=1" : ""));
  const home = page.getByRole("link", { name: "工程首页", exact: true });
  await expect(home).toBeVisible();
  await page.evaluate(async (boundary) => {
    const { commands } = await import("/src/lib/bindings.ts");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const book = await commands.localProjectSnapshot("fixture-project");
    const chapter = book.chapters[0];
    const bookmark = {
      projectId: book.id, chapterId: chapter.id, chapterTitle: chapter.title,
      runId: "shelf-run", unitIndex: 1, offsetMs: boundary ? 5000 : 1200,
    };
    await commands.saveListeningBookmark(bookmark);
    const status = {
      run: { id: bookmark.runId, projectId: book.id, chapterId: chapter.id,
        chapterTitle: chapter.title, mode: "narrator", status: "succeeded", adoption: "adopted" },
      units: [0, 1].map(index => ({ index, status: "done", mediaId: "clip-" + index,
        durationMs: 5000, range: { start: 0, end: 2 } })),
      arrangement: { pauses: [], revision: 0 },
    };
    window.shelfPlanCalls = [];
    commands.chapterAudioStatus = async () => status;
    window.shelfNextCalls = [];
    commands.chapterAudioNext = async (...args) => {
      window.shelfNextCalls.push(args);
      if (boundary !== "next") return null;
      const second = book.chapters[1];
      return {...status,run:{...status.run,id:"next-run",chapterId:second.id,chapterTitle:second.title}};
    };
    commands.chapterAudioPlayback = async (project, run, index, clip) => {
      window.shelfPlanCalls.push([project, run, index, clip]);
      if (!boundary && window.shelfPlanCalls.length === 1) throw new Error("plan unavailable");
      return chapterPlaybackPlan(status, run, index, clip);
    };
    window.Audio = class extends EventTarget {
      paused = true;
      currentTime = 0;
      load() {
        this.paused = true;
        this.currentTime = 0;
        queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata")));
      }
      play() { window.shelfAudio = this; this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
      pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
      removeAttribute() {}
    };
  }, boundary);
  await home.click();
  const resume = page.getByRole("button", { name: /^继续听《山海之间》/ });
  await expect(resume).toBeVisible();
  await expect(resume).toHaveText("继续听");
  await expect(page.getByRole("heading", { name: "山海之间", exact: true })).toBeVisible();
  return { resume, shelfRetry: page.getByRole("button", { name: /^重试播放《山海之间》/ }),
    bar: page.locator('[data-slot="chapter-playback-bar"]') };
}

test("shelf read errors stay local and a successful player retry clears the shelf", async ({ page }) => {
  const { resume, shelfRetry, bar } = await openShelf(page);
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const read = commands.chapterAudioStatus;
    commands.chapterAudioStatus = async () => {
      commands.chapterAudioStatus = read;
      throw new Error("bookmark lookup failed");
    };
  });
  await resume.click();
  await expect(shelfRetry).toBeVisible();
  await expect(bar).toHaveCount(0);
  await shelfRetry.click();
  await bar.getByRole("button", { name: "重试播放", exact: true }).click();
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^返回播放位置《山海之间》/ })).toBeVisible();
  await expect(shelfRetry).toHaveCount(0);
  expect(await page.evaluate(() => window.shelfPlanCalls)).toEqual(
    Array(2).fill(["fixture-project", "shelf-run", 1, false]),
  );
  await expect(bar.getByRole("slider")).toHaveAttribute("aria-valuetext", "0:06 / 0:10");
  expect(new URL(page.url()).pathname).toBe("/");
});

test("stopping playback supersedes a delayed shelf lookup", async ({ page }) => {
  const { resume, shelfRetry, bar } = await openShelf(page);
  await resume.click();
  await expect(shelfRetry).toBeVisible();
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const read = commands.chapterAudioStatus;
    commands.chapterAudioStatus = (...args) => new Promise(resolve => {
      window.finishShelfRead = () => resolve(read(...args));
    });
  });
  await shelfRetry.click();
  await expect.poll(() => page.evaluate(() => typeof window.finishShelfRead)).toBe("function");
  await bar.getByRole("button", { name: "停止播放" }).click();
  await expect(bar).toHaveCount(0);
  await page.evaluate(() => window.finishShelfRead());
  await expect(resume).toBeEnabled();
  expect(await page.evaluate(() => window.shelfPlanCalls.length)).toBe(1);
  await expect(bar).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/");
});


for (const boundary of ["last", "next"]) {
  test("shelf resumes at an audible clip when a chapter was finished: " + boundary, async ({ page }) => {
    const { resume } = await openShelf(page,boundary);
    await resume.click();
    const next = boundary === "next";
    const main = page.getByRole("main",{name:"章节工作台"});
    await expect(main).toHaveAttribute("data-chapter-id", next ? "chapter-1" : "chapter-0");
    const state = await page.evaluate(() => ({
      offset: window.shelfAudio.currentTime,
      playing: !window.shelfAudio.paused,
      calls: window.shelfPlanCalls, next:window.shelfNextCalls,
    }));
    expect(state.calls).toEqual([["fixture-project",next ? "next-run" : "shelf-run",next ? 0 : 1,false]]);
    expect(state.next).toEqual([["fixture-project","chapter-0","narrator"]]);
    expect(state.playing).toBe(true);
    expect(state.offset).toBe(0);
  });
}

test("update gives playback a safe way back and blocks restart on bookmark failure", async ({
  page,
}) => {
  const { resume, bar } = await openShelf(page, "last", true);
  await resume.click();
  await expect(page.getByRole("main", { name: "章节工作台" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await page.locator('[data-settings-opener="gear"]').click();
  await page.getByRole("link", { name: /关于/ }).click();
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("下载更新").click();
  await button("安装并重启").click();
  await expect(button("暂停并重启")).toBeVisible();
  await button("继续使用").click();
  expect(await page.evaluate(() => window.shelfAudio.paused)).toBe(false);
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    window.savePosition = commands.saveListeningBookmark;
    commands.saveListeningBookmark = async () => {
      throw new Error("fixture");
    };
  });
  await button("安装并重启").click();
  await button("暂停并重启").click();
  await expect(page.getByText(/无法保存收听位置/)).toBeVisible();
  expect(await page.evaluate(() => window.shelfAudio.paused)).toBe(true);
  expect(await page.evaluate(() => window.fixture.updateInstallCalls ?? 0)).toBe(0);
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    commands.saveListeningBookmark = window.savePosition;
  });
  await button("安装并重启").click();
  await expect.poll(() => page.evaluate(() => window.fixture.updateInstallCalls)).toBe(1);
});

test("unsaved import and ongoing listening share one non-destructive update prompt", async ({
  page,
}) => {
  const { resume, bar } = await openShelf(page, "last", true);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await resume.click();
  await expect(page.getByRole("main", { name: "章节工作台" })).toBeVisible();
  await page.getByRole("link", { name: "工程首页", exact: true }).click();
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.fixture.selectionResult = "file";
  });
  await button("导入小说").click();
  await button("选择 TXT 文件").click();
  const title = page.getByRole("textbox", { name: "书名", exact: true });
  await title.fill("保留这份草稿");
  await page.locator('[data-settings-opener="gear"]').click();
  await page.getByRole("link", { name: /关于/ }).click();
  await button("下载更新").click();
  await button("安装并重启").click();
  await expect(page.getByRole("alertdialog")).toHaveCount(1);
  await expect(page.getByText(/重启将暂停播放/)).toBeVisible();
  await expect(button("放弃未提交的导入并安装")).toBeVisible();
  await button("返回处理").click();
  await button("退出设置").click();
  await expect(title).toHaveValue("保留这份草稿");
  expect(await page.evaluate(() => window.shelfAudio.paused)).toBe(false);
  expect(await page.evaluate(() => window.fixture.updateInstallCalls ?? 0)).toBe(0);
});

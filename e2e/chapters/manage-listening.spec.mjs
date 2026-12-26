import { expect, test } from "@playwright/test";

const book = "/project/fixture-project?fixture=desktop&analysis=1&audio=1";
const panel = '[data-slot="playback-queue-panel"]';
const row = '[data-slot="chapter-directory-row"]';

test("an arbitrary chapter can prepare a bounded range without switching reader or playing", async ({
  page,
}) => {
  await page.goto(book);
  const reader = page.locator("main[data-chapter-id]");
  const reading = await reader.getAttribute("data-chapter-id");
  const chapter = page.locator(row).nth(1);
  await chapter.hover();
  await chapter.getByRole("button", { name: /编辑章节|章节操作/ }).click();
  await page.getByRole("menuitem", { name: "从此章连播" }).click();
  const queue = page.locator(panel);
  await expect(queue.getByLabel("起始章")).toHaveValue("2");
  await expect(queue.getByLabel("连续收听章数")).toHaveValue("2");
  await queue.getByRole("button", { name: "仅生成", exact: true }).click();
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await expect(queue.getByRole("listitem").first()).toContainText("第2章");
  await expect(reader).toHaveAttribute("data-chapter-id", reading);
  await expect(page.getByRole("button", { name: "暂停自动开播" })).toHaveCount(
    0,
  );
});

test("a waiting row can preempt generation without moving text", async ({
  page,
}) => {
  await page.goto(book + "&batchProgress=1");
  await page.getByRole("button", { name: "连播队列" }).click();
  const queued = page.locator(panel).getByRole("listitem").last();
  await queued.getByRole("button", { name: /队列操作/ }).click();
  await page.locator('[role="menuitem"][data-action="now"]').click();
  await expect
    .poll(() => page.evaluate(() => window.fixture.queueEdits))
    .toEqual([{ kind: "now", chapterId: "chapter-2", count: 1 }]);
  await expect(page.locator("main[data-chapter-id]")).toHaveAttribute(
    "data-chapter-id",
    "chapter-0",
  );
});

test("manual completion survives filtering and resetting progress", async ({
  page,
}) => {
  await page.goto(book);
  const chapter = page.locator(row).nth(1);
  await chapter.hover();
  await chapter.getByRole("button", { name: /编辑章节|章节操作/ }).click();
  await page.getByRole("menuitem", { name: "标记为已听完" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.fixture.listeningLibrary?.history.length),
    )
    .toBe(1);
  await page.getByRole("button", { name: "筛选章节" }).click();
  await page.getByText("最近收听", { exact: true }).click();
  await expect(page.locator(row)).toHaveCount(1);
  await page.locator(row).hover();
  await page
    .locator(row)
    .getByRole("button", { name: /编辑章节|章节操作/ })
    .click();
  await page.getByRole("menuitem", { name: "重置收听进度" }).click();
  await expect(page.locator(row)).toHaveCount(0);
});

test("storage requires a fresh confirmation and cancellation keeps files", async ({
  page,
}) => {
  await page.goto(book);
  await page.getByRole("button", { name: "目录选项" }).click();
  await page.getByRole("button", { name: "管理录音空间" }).click();
  await page.getByRole("button", { name: "清理录音…" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "取消" })
    .click();
  expect(await page.evaluate(() => window.fixture.cleaned)).toBeUndefined();
  await page.getByRole("button", { name: "清理录音…" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "永久删除" })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.fixture.cleaned))
    .toBe("preview");
});

test("per-book lookahead stays opt-in and the timer can be cancelled", async ({
  page,
}) => {
  await page.goto(book);
  await page.getByRole("button", { name: "本书音频设置" }).click();
  const group = page.getByRole("radiogroup", { name: "提前生成章数" });
  await expect(group.getByRole("radio", { name: "关闭" })).toBeChecked();
  await group.getByRole("radio", { name: "3 章" }).click();
  await expect
    .poll(() => page.evaluate(() => window.fixture.listeningLibrary?.ahead))
    .toBe(3);
  await page.keyboard.press("Escape");
  const timer = page.getByRole("button", { name: "睡眠定时" });
  await timer.click();
  await page.getByRole("button", { name: "15 分钟" }).click();
  const cancel = page.getByRole("button", { name: "取消定时" });
  if (!(await cancel.isVisible())) await timer.click();
  await cancel.click();
  await expect(cancel).toHaveCount(0);
});

for (const pause of [false, true]) {
  test(`late switch keeps old media until ready and respects pause=${pause}`, async ({
    page,
  }) => {
    await page.goto("/__chapter-player");
    await page.evaluate(async () => {
      const { mountPlayer } = await import(
        "/tests/helpers/chapter-player-fixture.tsx"
      );
      const { commands } = await import("/src/lib/bindings.ts");
      window.isTauri = true;
      const player = mountPlayer();
      const audio = (id) => ({
        run: {
          projectId: "p",
          id,
          chapterId: id,
          mode: "narrator",
          status: "succeeded",
        },
        arrangement: { revision: 0, pauses: [] },
        units: [{ index: 0, status: "done", durationMs: 8000, mediaId: id }],
      });
      player.render(audio("old"));
      await player.call("start", 0);
      commands.listeningBatchStatus = async () => ({
        id: "batch",
        projectId: "p",
        mode: "narrator",
        status: "running",
        chapters: [
          { chapterId: "new", stage: "generating", runId: "new" },
          { chapterId: "old", stage: "completed", runId: "old" },
        ],
      });
      commands.chapterAudioStatus = () =>
        new Promise((resolve) => {
          window.releaseSwitch = () => {
            player.render(audio("new"));
            resolve(audio("new"));
          };
        });
      window.probe = player;
      player.followPrepared("new", 1);
    });
    await page.waitForFunction(() => !!window.releaseSwitch);
    expect(
      await page.evaluate(() => window.probe.snapshot().target.chapterId),
    ).toBe("old");
    expect(await page.evaluate(() => window.probe.snapshot().paused)).toBe(
      false,
    );
    if (pause) await page.evaluate(() => window.probe.call("toggle"));
    await page.evaluate(() => window.releaseSwitch());
    if (pause) {
      await expect
        .poll(() => page.evaluate(() => window.probe.batchCursor()))
        .toBeNull();
      expect(
        await page.evaluate(() => window.probe.snapshot().target.chapterId),
      ).toBe("old");
      expect(await page.evaluate(() => window.probe.snapshot().paused)).toBe(
        true,
      );
    } else {
      await expect
        .poll(() =>
          page.evaluate(() => window.probe.snapshot().target.chapterId),
        )
        .toBe("new");
      expect(await page.evaluate(() => window.probe.batchCursor().index)).toBe(
        0,
      );
    }
  });
}

test("generation priority cannot change the next automatic listening chapter", async ({
  page,
}) => {
  await page.goto("/__chapter-player");
  await page.evaluate(async () => {
    const { mountPlayer } = await import(
      "/tests/helpers/chapter-player-fixture.tsx"
    );
    const { commands } = await import("/src/lib/bindings.ts");
    window.isTauri = true;
    const player = mountPlayer();
    const audio = (id) => ({
      run: {
        projectId: "p",
        id,
        chapterId: id,
        mode: "narrator",
        status: "succeeded",
      },
      arrangement: { revision: 0, pauses: [] },
      units: [{ index: 0, status: "done", durationMs: 8000, mediaId: id }],
    });
    commands.bookAudioSettings = async () => ({
      preferences: { playback: "continuous" },
    });
    commands.listeningChange = async () => null;
    commands.localProjectSnapshot = async () => ({
      id: "p",
      chapters: ["10", "11", "50"].map((id) => ({ id })),
    });
    commands.listeningBatchStatus = async () => ({
      id: "batch",
      projectId: "p",
      mode: "narrator",
      status: "running",
      chapters: ["10", "50", "11"].map((id) => ({
        chapterId: id,
        stage: "completed",
        runId: id,
      })),
    });
    commands.chapterAudioStatus = async (_, id) => {
      await Promise.resolve();
      player.render(audio(id));
      return audio(id);
    };
    player.render(null);
    window.probe = player;
    player.follow();
  });
  await expect
    .poll(() => page.evaluate(() => window.probe.snapshot().target?.chapterId))
    .toBe("10");
  await page.evaluate(() => window.probe.event("ended"));
  await expect
    .poll(() => page.evaluate(() => window.probe.snapshot().target?.chapterId))
    .toBe("11");
});

test("failed history reads keep the directory usable and do not imply missing recordings", async ({
  page,
}) => {
  await page.goto(book + "&libraryFailure=1");
  const alert = page.getByRole("alert").filter({ hasText: "无法读取收听记录" });
  await expect(alert).toBeVisible();
  await expect(page.locator(row)).toHaveCount(3);
  await expect(
    page.locator(row).getByRole("button", { name: /生成并播放/ }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    window.fixture.libraryRecovered = true;
  });
  await alert.getByRole("button", { name: "重试读取" }).click();
  await expect(page.getByRole("button", { name: "筛选章节" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some(
        ({ command }) => command === "listening_batch_start",
      ),
    ),
  ).toBe(false);
});

test("a failed chapter is skipped only on explicit request and keeps its retry action", async ({
  page,
}) => {
  await page.goto(book + "&batchProgress=1");
  await page.evaluate(() => {
    window.fixture.batchChapterStage = "failed";
    window.fixture.notifyBatchChange("batch");
  });
  await page.getByRole("button", { name: "连播队列" }).click();
  const failed = page.locator(panel).getByRole("listitem").nth(1);
  await expect(failed).toContainText("失败");
  await failed.getByRole("button", { name: /队列操作/ }).click();
  await expect(page.getByRole("menuitem", { name: "重试生成" })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.queueEdits ?? [])).toEqual(
    [],
  );
  await page.getByRole("menuitem", { name: "跳过并生成播放下一章" }).click();
  await expect
    .poll(() => page.evaluate(() => window.fixture.queueEdits))
    .toEqual([{ kind: "now", chapterId: "chapter-2", count: 1 }]);
  await expect(failed).toContainText("失败");
});

test("a later manual choice wins while the requested handoff still has no run", async ({
  page,
}) => {
  await page.goto("/__chapter-player");
  await page.evaluate(async () => {
    const { mountPlayer } = await import(
      "/tests/helpers/chapter-player-fixture.tsx"
    );
    const { commands } = await import("/src/lib/bindings.ts");
    window.isTauri = true;
    const workspace = {
      projectId: "p",
      mode: "narrator",
      chapterId: "old",
      chapters: ["old", "first", "last"].map((id) => ({ id, title: id })),
    };
    const player = mountPlayer(false, workspace);
    const audio = (id) => ({
      run: {
        projectId: "p",
        id,
        chapterId: id,
        mode: "narrator",
        status: "succeeded",
        adoption: "adopted",
      },
      arrangement: { revision: 0, pauses: [] },
      units: [{ index: 0, status: "done", durationMs: 8000, mediaId: id }],
    });
    commands.listeningLibrary = async () => ({
      ahead: 0,
      history: [],
      playable: ["old", "last"],
    });
    commands.listeningBatchStatus = async (_, id) => {
      if (!id) return null;
      return new Promise((resolve) => {
        window.finishFirst = () =>
          resolve({
            id: "batch",
            projectId: "p",
            mode: "narrator",
            status: "running",
            chapters: [
              { chapterId: "first", stage: "generating", runId: "first" },
            ],
          });
      });
    };
    commands.chapterAudioStatus = async (_, id) => {
      if (id === "last")
        await new Promise((resolve) => {
          window.finishLast = resolve;
        });
      await Promise.resolve();
      player.render(audio(id));
      return audio(id);
    };
    player.render(audio("old"));
    await player.call("start", 0);
    window.probe = player;
    player.followPrepared("first", 0);
  });
  await page.waitForFunction(() => !!window.finishFirst);
  await page.evaluate(() => {
    window.last = window.probe.choose("last");
    window.finishFirst();
  });
  await expect
    .poll(() => page.evaluate(() => window.probe.batchCursor()))
    .toBeNull();
  await page.evaluate(() => {
    window.finishLast();
    return window.last;
  });
  await expect
    .poll(() => page.evaluate(() => window.probe.snapshot().target?.chapterId))
    .toBe("last");
});

test("a partially generated chapter resumes the matching run at its bookmark", async ({
  page,
}) => {
  await page.goto("/__chapter-player");
  await page.evaluate(async () => {
    const { mountPlayer } = await import(
      "/tests/helpers/chapter-player-fixture.tsx"
    );
    const { commands } = await import("/src/lib/bindings.ts");
    window.isTauri = true;
    const workspace = {
      projectId: "p",
      mode: "narrator",
      chapterId: "partial",
      chapters: [{ id: "partial", title: "Partial" }],
    };
    const player = mountPlayer(false, workspace);
    const run = {
      projectId: "p",
      id: "recording",
      chapterId: "partial",
      mode: "narrator",
      status: "running",
    };
    const audio = {
      run,
      arrangement: { revision: 0, pauses: [] },
      units: [
        { index: 0, status: "done", durationMs: 8000, mediaId: "clip" },
        { index: 1, status: "pending", mediaId: null },
      ],
    };
    commands.listeningLibrary = async () => ({
      ahead: 0,
      playable: [],
      history: [
        {
          chapterId: "partial",
          finished: false,
          bookmark: {
            projectId: "p",
            chapterId: "partial",
            runId: "recording",
            unitIndex: 0,
            offsetMs: 3200,
          },
        },
      ],
    });
    commands.listeningBatchStatus = async () => ({
      id: "batch",
      projectId: "p",
      mode: "narrator",
      status: "running",
      chapters: [
        { chapterId: "partial", stage: "generating", runId: "recording" },
      ],
    });
    commands.chapterAudioStatus = async (_, id, mode, runId) =>
      runId === "recording" ? audio : null;
    player.render(audio);
    window.probe = player;
  });
  await page.waitForFunction(() => window.probe.canResume("partial"));
  await page.evaluate(() => window.probe.resumeChapter("partial"));
  await expect
    .poll(() => page.evaluate(() => window.probe.snapshot().currentTime))
    .toBe(3.2);
});

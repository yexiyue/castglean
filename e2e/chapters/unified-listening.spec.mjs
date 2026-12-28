import { expect, test } from "@playwright/test";
import { chapterTask, openRightView } from "../chapter-task.mjs";

const route = "/project/fixture-project?fixture=desktop&analysis=1&audio=1&holdListening=1";
const calls = (page, name) => page.evaluate(command => window.fixture.calls
  .filter(call => call.command === command).map(call => call.args), name);

test("the saved analysis explicitly starts just this chapter and does not interrupt a draft", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(route);
  await (await chapterTask(page, "分析本章角色")).click();
  const card = page.locator("[data-analysis-review-card]");
  const listen = card.getByRole("button", { name: "自动配音并播放" });
  await expect(listen).toBeEnabled();
  await expect(card).toContainText("2 处由旁白代读");
  await expect(card.getByRole("button",{name:"查看归属"})).toBeVisible();
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  await expect(bar.getByRole("button",{name:"自动配音并播放"})).toBeEnabled();
  expect(await calls(page, "listening_batch_start")).toHaveLength(0);
  expect(await calls(page, "chapter_audio_start")).toHaveLength(0);
  const draft = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await draft.fill("先保留我正在写的下一条消息");
  await page.getByRole("button",{name:"下一章",exact:true}).click();
  await expect(listen).toHaveCount(0);
  await page.getByRole("button",{name:"上一章",exact:true}).click();
  await expect(listen).toBeEnabled();
  await listen.click();
  await expect(card.getByRole("button",{name:"正在检查"})).toBeDisabled();
  await expect(bar).toContainText("正在检查");
  await page.evaluate(() => window.fixture.checkpointListening("casting"));
  await expect(bar).toContainText("正在分配音色");
  await expect(card.getByRole("button",{name:"正在分配音色"})).toBeDisabled();
  await page.evaluate(() => window.fixture.checkpointListening("waiting_for_audio"));
  await expect(bar).toContainText("等待生成音频");
  await expect(card.getByRole("button",{name:"等待生成音频"})).toBeDisabled();
  await expect(bar).not.toContainText(/缺少音色|缺少配音|生成条件待处理|0\/1/);
  await expect(draft).toHaveValue("先保留我正在写的下一条消息");
  expect(await calls(page, "agent_start")).toHaveLength(1);
  expect(await calls(page, "listening_batch_start")).toEqual([{
    request:expect.objectContaining({firstChapterId:"chapter-0",projectId:"fixture-project",target:{kind:"multi_role_chapter"}}),
  }]);
  await bar.getByRole("button",{name:"本书音频设置"}).click();
  await expect(page.getByRole("radio",{name:"多角色",exact:true})).toBeChecked();
});

test("an analyzed chapter without a chat model uses host admission and can retry a failed read", async ({ page }) => {
  await page.goto(route + "&no-default=1&groupSpeech=1&theme=dark&locale=en");
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  await bar.getByRole("button", {name:"Book audio settings"}).click();
  const settings = page.getByRole("dialog", {name:"Book audio settings"});
  await settings.getByRole("radio",{name:"Multiple characters"}).check();
  const start = settings.getByRole("button",{name:"Assign voices and play"});
  await expect(start).toBeEnabled();
  await start.click();
  await expect(bar).toContainText("山雨");
  expect(await calls(page,"listening_batch_start")).toEqual([{
    request: expect.objectContaining({target:{kind:"multi_role_chapter"},configuration:null}),
  }]);
  expect(await calls(page,"agent_start")).toHaveLength(0);
  await page.evaluate(() => {
    window.fixture.failListeningRead = true;
    window.fixture.notifyBatchChange(window.fixture.singleBatch.id);
  });
  await bar.getByRole("button",{name:"Play queue"}).click();
  const queue = page.locator('[data-slot="playback-queue-panel"]');
  await expect(queue.getByRole("button",{name:/Retry|Reload|Read .*again/})).toBeVisible();
  await page.evaluate(() => { window.fixture.failListeningRead = false; window.fixture.checkpointListening("casting"); });
  await expect(queue).toContainText("Assigning voices");
  expect(await calls(page,"listening_batch_start")).toHaveLength(1);
});

test("a rejected start and a failed preference save have separate recovery actions", async ({ page }) => {
  await page.route("**/src/lib/telemetry.ts*", async (request) => {
    if (request.request().url().includes("original")) return request.continue();
    await request.fulfill({
      contentType: "text/javascript",
      body: `export * from "/src/lib/telemetry.ts?original";
        export function captureAnalyticsEvent(name, fields) {
          if (name.startsWith("listening_")) (window.listeningEvents ??= []).push([name, fields]);
        }`,
    });
  });
  await page.goto(route);
  await (await chapterTask(page, "分析本章角色")).click();
  const card = page.locator("[data-analysis-review-card]");
  await page.evaluate(() => { window.fixture.failStart = "busy"; });
  await card.getByRole("button", { name: "自动配音并播放" }).click();
  await expect(card.getByRole("alert")).toHaveText("已有制作任务，请稍后重试");
  await page.evaluate(() => {
    window.fixture.failStart = null;
    window.fixture.failListeningSettings = true;
  });
  await card.getByRole("button", { name: "重试收听" }).click();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "正在检查" })).toBeDisabled();
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  await bar.getByRole("button", { name:"本书音频设置" }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await expect(settings.getByText(/未能保存/)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("fixture-book-audio-fixture-project") ?? "{}").mode ?? null)).toBeNull();
  await settings.getByRole("button", {name: "设为默认", exact:true}).click();
  await expect(settings.getByRole("radio", {name:"多角色",exact:true})).toBeChecked();
  await expect(settings.getByText(/未能保存/)).toHaveCount(0);
  expect(await calls(page,"listening_batch_start")).toHaveLength(2);
  const selected = ["listening_chapter_selected", { entry: "assistant", action: "play" }];
  expect(await page.evaluate(() => window.listeningEvents)).toEqual([
    selected,
    ["listening_playback_failed", { mode: "multi_role", batch: true, entry: "assistant", reason: "request" }],
    selected,
  ]);
});

for (const late of [false, true]) {
  test(`an assistant request supersedes a ${late ? "late" : "visible"} rejection for the same chapter`, async ({ page }) => {
    await page.goto(route);
    await (await chapterTask(page, "分析本章角色")).click();
    const card = page.locator("[data-analysis-review-card]");
    const bar = page.locator('[data-slot="chapter-playback-bar"]');
    await page.evaluate((late) => {
      const api = window.__TAURI_INTERNALS__;
      const invoke = api.invoke;
      api.invoke = (command, args, options) => {
        if (command !== "listening_batch_start") return invoke(command, args, options);
        api.invoke = invoke;
        return new Promise((_, reject) => {
          window.fixture.rejectStart = () => reject("busy");
          if (!late) window.fixture.rejectStart();
        });
      };
    }, late);
    await card.getByRole("button", { name: "自动配音并播放" }).click();
    if (late) {
      await expect(card.getByRole("button", { name: "正在准备收听" })).toBeDisabled();
    } else {
      for (const surface of [card, bar]) {
        await expect(surface.getByRole("alert")).toHaveText("已有制作任务，请稍后重试");
      }
    }
    // Another entry point starts the chapter, without retrying the local button.
    await page.evaluate(async () => {
      await window.__TAURI_INTERNALS__.invoke("listening_batch_start", {
        request: {
          projectId: "fixture-project", firstChapterId: "chapter-0",
          requestId: "assistant-start", target: { kind: "multi_role_chapter" },
        },
      });
      window.fixture.checkpointListening("casting");
    });
    await expect(card.getByRole("button", { name: "正在分配音色" })).toBeDisabled();
    if (late) {
      await page.evaluate(() => window.fixture.rejectStart());
      await expect.poll(async () => (await calls(page, "listening_batch_status"))
        .some(args => args.batchId && args.batchId !== "assistant-start")).toBe(true);
    }
    await expect(card.getByRole("alert")).toHaveCount(0);
    await expect(bar.getByRole("alert")).toHaveCount(0);
    await page.evaluate(() => window.fixture.checkpointListening("failed", "voice_required"));
    for (const surface of [card, bar]) {
      await expect(surface.getByRole("alert")).toHaveText("缺少可用音色");
    }
    await expect(bar.getByRole("button", { name: "查看模型中心" })).toBeVisible();
    await page.evaluate(() => window.fixture.checkpointListening("failed", "narrator_changed"));
    for (const surface of [card, bar]) {
      await expect(surface.getByRole("alert")).toHaveText("旁白已更改，批次结束后可用新配音重试");
    }
    await expect(bar.getByRole("button", { name: "查看模型中心" })).toHaveCount(0);
  });
}

test("an explicit narrator choice takes precedence over an analysis suggestion", async ({page}) => {
  await page.goto(route);
  await (await chapterTask(page, "分析本章角色")).click();
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  await expect(bar.getByRole("button",{name:"自动配音并播放"})).toBeVisible();
  expect((await calls(page,"book_audio_settings")).some(({change})=>change?.kind==="mode")).toBe(false);
  await bar.getByRole("button",{name:"本书音频设置"}).click();
  await page.getByRole("radio", {name:"单音色旁白"}).check();
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button",{name:"开始听"})).toBeEnabled();
  await expect(bar.getByRole("button",{name:"自动配音并播放"})).toHaveCount(0);
  await expect(page.locator("[data-analysis-review-card]").getByRole("button",{name:"自动配音并播放"})).toBeEnabled();
  expect(await calls(page,"listening_batch_start")).toHaveLength(0);
});

test("pause before the first clip suspends autoplay only and audio read retry does not create another job", async ({ page }) => {
  await page.goto(route);
  await (await chapterTask(page, "分析本章角色")).click();
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  await bar.getByRole("button", {name:"自动配音并播放"}).click();
  await bar.getByRole("button", {name:"暂停自动开播"}).click();
  await page.evaluate(() => {
    window.fixture.failFirstClip = true;
    window.fixture.checkpointListening("generating");
  });
  await expect(bar).toContainText("自动开播已暂停");
  await expect(bar.getByRole("button", {name:"停止生成"})).toBeEnabled();
  expect(await calls(page,"chapter_audio_playback")).toHaveLength(0);
  await bar.getByRole("button", {name:"恢复自动开播"}).click();
  await expect(bar).toContainText("未能读取章节音频，请重试");
  await page.evaluate(() => {window.fixture.failFirstClip = false;});
  await bar.getByRole("button", {name:"重试播放"}).click();
  await expect.poll(async () => (await calls(page,"chapter_audio_playback")).length).toBe(1);
  await expect(bar).not.toContainText("未能读取章节音频");
  expect(await calls(page,"listening_batch_start")).toHaveLength(1);
});

test("a saved candidate and an outdated result do not take over playback", async ({ page }) => {
  await page.goto(route + "&agentScenario=analysis-result&candidateState=pending");
  await openRightView(page,"assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("重新分析本章");
  await input.press("Enter");
  const card = page.locator("[data-analysis-review-card]");
  await expect(card.getByRole("button",{name:"采用候选"})).toBeEnabled();
  await expect(card.getByRole("button",{name:"自动配音并播放"})).toHaveCount(0);
  expect(await calls(page,"listening_batch_start")).toHaveLength(0);
});

test("paused listening expands in place through the final clip, including authored pauses", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const player = mountPlayer();
    const publish = (count, revision = 1) => {
      player.render({
        run: {id:"r",projectId:"p",chapterId:"c",mode:"multi_role",chapterTitle:"C",status:count === 3?"succeeded":"running",revision:count},
        arrangement: {revision,pauses:[{afterIndex:0,durationMs:500}]},
        units: [0,1,2].map(index => ({ index, status: index < count ? "done" : "pending",
          mediaId: index < count ? "clip-" + index : null, durationMs: index < count ? 2000 : null })),
      });
    };
    window.growing = { player,publish };
    publish(1);
    await player.resumeBookmark(0,0);
    player.event("loadedmetadata");
    player.latestMedia().currentTime = 1.25;
    player.event("timeupdate");
    await player.call("toggle");
  });
  const snapshot = () => page.evaluate(() => window.growing.player.snapshot());
  await expect.poll(snapshot).toMatchObject({ active:true, paused:true, time:1.25, duration:2.5, playCalls:1 });
  await page.evaluate(() => window.growing.publish(3));
  await expect.poll(snapshot).toMatchObject({ paused:true, time:1.25, duration:6.5, currentTime:1.25, playCalls:1 });
  await page.evaluate(() => window.growing.player.call("toggle"));
  await page.evaluate(() => window.growing.player.event("ended"));
  expect(await snapshot()).toMatchObject({ pauseAfter:0,time:2,gapIndex:null, offsetMs:2000 });
  await page.evaluate(() => window.growing.player.event("ended"));
  expect(await snapshot()).toMatchObject({ time:2.5,unit:{index:1},active:true,playing:true,gapIndex:null });
  await page.evaluate(() => window.growing.player.call("seek",5.75));
  expect(await snapshot()).toMatchObject({ time:5.75,unit:{index:2},offsetMs:1250 });
});

test("a late plan may not restart a stopped player or cross an arrangement revision", async ({ page }) => {
  await page.goto("/");
  const final = await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { commands } = await import("/src/lib/bindings.ts");
    const player = mountPlayer();
    const publish = (n, revision) => player.render({
      run:{ id:"r",projectId:"p",chapterId:"c",mode:"multi_role",status:"running",revision:n },
      arrangement: {revision,pauses:[]},
      units:[0,1].map(index => ({index, status:index<n?"done":"pending", mediaId:index<n?"clip"+index:null, durationMs:1000})),
    });
    publish(1,1);
    await player.resumeBookmark(0,0);
    const original = commands.chapterAudioPlayback;
    let release;
    let expanded = 0;
    commands.chapterAudioPlayback = async (...args) => {
      expanded++;
      const plan = await original(...args);
      return new Promise(resolve => {release=()=>resolve(plan)});
    };
    publish(2,2);
    const changed = expanded;
    publish(2,1);
    await new Promise(requestAnimationFrame);
    await player.call("stop");
    release();
    await new Promise(requestAnimationFrame);
    const state = player.snapshot();
    player.dispose();
    return { changed, expanded, state };
  });
  expect(final).toMatchObject({changed:0,expanded:1,state:{active:false,time:0,duration:0,paused:true,playCalls:1}});
});

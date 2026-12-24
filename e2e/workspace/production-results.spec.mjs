import { expect, test } from "@playwright/test";

const path = "/project/fixture-project?fixture=desktop&analysis=1&audio=1";

async function recentTasks(page, language) {
  const en = language === "en";
  await page.goto(path + (en ? "&locale=en&theme=dark" : ""));
  const trigger = page.getByRole("button", { name: en ? "Production results" : "制作结果", exact: true });
  await trigger.waitFor();
  await page.evaluate(async () => {
    const { commands, events } = await import("/src/lib/bindings.ts");
    const project = await commands.localProjectSnapshot("fixture-project");
    const run = {
      id: "active", projectId: project.id, chapterId: project.chapters[1].id,
      chapterTitle: project.chapters[1].title, status: "running", stage: "generating",
      models: [], mode: "narrator", unitCount: 10, completedUnits: 4, inheritedUnits: 2,
      revision: 3, createdAt: "1800000000", finalDurationMs: null, kind: "redo", adoption: "none",
    };
    const other = { ...run, chapterId: project.chapters[0].id, chapterTitle: project.chapters[0].title, mode: "multi_role" };
    window.historyTest = { reads: 0, failed: false, run, closed: 0 };
    events.chapterAudioUpdate.listen = async cb => {
      window.historyTest.update = payload => cb({payload});
      return () => { window.historyTest.closed++; };
    };
    commands.chapterAudioRecentTasks = async () => {
      window.historyTest.reads++;
      if (window.historyTest.failed) throw new Error("test IPC error");
      return [
        {run}, {run: {...other, id:"pending", status:"succeeded", finalDurationMs:123400, adoption:"pending"}},
        {run: {...other, id:"final", status:"succeeded", finalDurationMs:131200, adoption:"adopted"}},
        {run: {...other, id:"failed", status:"failed", error:"internal exception"}},
        {run: {...run, id:"removed", chapterId:"removed", chapterTitle:"曾有一章", status:"interrupted"}},
      ];
    };
  });
  return trigger;
}

for (const locale of ["zh", "en"]) {
  test("recent production shows actual work, then opens the right chapter without starting audio in " + locale, async ({ page }) => {
    const en = locale === "en";
    await page.setViewportSize({ width: en ? 640 : 1024, height: 580 });
    const open = await recentTasks(page, locale);
    await open.click();
    const list = page.getByRole("main").locator('[data-slot="list-table"]');
    const rows = list.locator("tbody tr");
    const heading = page.getByRole("main").getByRole("heading");
    await expect(heading).toHaveCount(1);
    await expect(heading).toHaveText(en ? "Recent production" : "最近制作");
    await expect.poll(async () => {
      const title = await heading.boundingBox();
      const box = await list.boundingBox();
      return title && box ? Math.abs(title.x - box.x) : Infinity;
    }).toBeLessThan(2);
    await expect(rows).toHaveCount(5);
    await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow","25");
    await expect(list).toContainText("2:03");
    await expect(list).not.toContainText("internal exception");
    await expect(list.getByRole("button",{name: en ? /Open chapter/ : /打开章节/})).toHaveCount(4);
    await expect(list.getByRole("button",{name:en ? "Export WAV":"导出 WAV",exact:true})).toHaveCount(1);
    await expect(list.getByText(en ? "Chapter removed" : "章节已移除")).toBeVisible();
    expect(await list.locator("table").evaluate(el => el.scrollWidth <= el.parentElement.clientWidth)).toBe(true);
    await page.evaluate(() => {
      const {run, update} = window.historyTest;
      update({ ...run, completedUnits: 8, revision: 6 });
      update({ ...run, completedUnits: 3, revision: 4 });
      update({ ...run, projectId: "other", completedUnits: 10, revision: 7 });
    });
    await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow","75");
    await rows.first().getByRole("button").first().press("Enter");
    await expect(page.locator("main:visible")).toHaveAttribute("data-chapter-id",
      await page.evaluate(() => window.historyTest.run.chapterId));
    await expect.poll(() => page.evaluate(() => window.historyTest.closed)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.fixture.calls.filter(call =>
      ["chapter_audio_start","chapter_audio_adopt","chapter_audio_playback","listening_batch_start"].includes(call.command)))).toEqual([]);
  });
}

test("production errors are retryable and a failed refresh retains the visible rows", async ({page}) => {
  const open = await recentTasks(page, "zh");
  await page.evaluate(() => {window.historyTest.failed=true;});
  await open.click();
  await expect(page.getByText("无法读取制作记录")).toBeVisible();
  const retry = page.getByRole("button", {name:"重新读取",exact:true});
  await page.evaluate(() => {window.historyTest.failed=false;});
  await retry.click();
  await expect(page.getByText("待采用",{exact:true})).toBeVisible();
  await page.evaluate(() => {
    window.historyTest.failed=true;
    const {run,update}=window.historyTest;
    update({...run,status:"succeeded",adoption:"pending",revision:5});
  });
  await expect(page.getByRole("alert")).toContainText("刷新失败");
  await expect(page.getByRole("main").locator("tbody tr")).toHaveCount(5);
  await expect(page.getByRole("main")).not.toContainText("test IPC error");
  await page.evaluate(() => {window.historyTest.failed=false;});
  await retry.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

async function openExports(page, locale = "zh") {
  const open = await recentTasks(page, locale);
  await page.evaluate(async () => {
    const {commands} = await import("/src/lib/bindings.ts");
    const h = window.historyTest;
    h.exports = [];
    h.lookups = [];
    h.cancels = [];
    h.reveals = [];
    h.job = { id: "wav-1", runId: "final", revision: 4, status: "running", progress: null, completed: 0, total: 2, filename: "河上.wav" };
    commands.chapterAudioExport = async (projectId, runId) => {
      h.exports.push([projectId,runId]);
      if (h.startError) throw h.startError;
      if (h.dismiss) return null;
      h.job.runId = runId;
      return structuredClone(h.job);
    };
    commands.chapterAudioExportStatus = async (id) => {
      h.lookups.push(id);
      if (h.readError) throw new Error("private IPC failure");
      return structuredClone(h.job);
    };
    commands.chapterAudioExportCancel = async (id) => {
      h.cancels.push(id);
      h.job.status = "cancelled";
    };
    commands.chapterAudioExportReveal = async (id) => {
      h.reveals.push(id);
      if (h.revealError) throw "not_found";
    };
  });
  await open.click();
  const root = page.getByRole("main");
  await expect(root.locator("tbody tr")).toHaveCount(5);
  return root;
}

test("WAV export checks a running receipt on return and never writes again on status retry", async ({page}) => {
  const root = await openExports(page);
  const row = root.locator("tbody tr").nth(2);
  const button = row.getByRole("button", {name:"导出 WAV",exact:true});
  await page.evaluate(() => { window.historyTest.dismiss = true; });
  await button.click();
  await expect(button).toBeEnabled();
  await expect(row.getByRole("progressbar")).toHaveCount(0);
  await page.evaluate(() => { window.historyTest.dismiss = false; });
  await button.press("Enter");
  const meter = row.getByRole("progressbar", {name:"WAV 导出进度"});
  await expect(meter).toBeVisible();
  await expect(meter).not.toHaveAttribute("aria-valuenow",/.+/);
  await page.evaluate(() => { window.historyTest.job.progress = 0.37; });
  await expect(meter).toHaveAttribute("aria-valuenow", "37");
  await page.getByRole("button",{name:"章节制作",exact:true}).click();
  await page.evaluate(() => { window.historyTest.readError = true; });
  await page.getByRole("button",{name:"制作结果",exact:true}).click();
  await expect(row.getByRole("alert")).toContainText("无法读取导出进度");
  await expect(root).not.toContainText("private IPC failure");
  await page.evaluate(() => {
    window.historyTest.readError = false;
    Object.assign(window.historyTest.job, {progress:1,completed:2});
  });
  await row.getByRole("button",{name:"重新查询"}).click();
  await expect(meter).toHaveAttribute("aria-valuetext","正在保存");
  await expect(row.getByRole("button",{name:/在文件夹中显示/})).toHaveCount(0);
  await page.evaluate(() => { window.historyTest.job.status = "succeeded"; });
  const reveal = row.getByRole("button", {name:"在文件夹中显示 河上.wav"});
  await expect(reveal).toBeVisible();
  await page.evaluate(() => { window.historyTest.revealError = true; });
  await reveal.click();
  await expect(row.getByRole("alert")).toContainText("找不到已保存的文件");
  await page.evaluate(() => { window.historyTest.revealError = false; });
  await reveal.click();
  await expect(row.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => window.historyTest.exports)).toEqual(Array(2).fill(["fixture-project","final"]));
  expect(await page.evaluate(() => [...new Set(window.historyTest.lookups)])).toEqual(["wav-1"]);
  expect(await page.evaluate(() => window.historyTest.reveals)).toEqual(["wav-1","wav-1"]);
});

test("WAV export cancels or retries in the adopted row and hides internal errors", async ({page}) => {
  await page.setViewportSize({width:548,height:550});
  const root = await openExports(page, "en");
  await root.getByRole("button",{name:"Export WAV",exact:true}).click();
  await root.getByRole("button",{name:"Cancel export"}).click();
  const retry = root.getByRole("button",{name:"Retry WAV export"});
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.historyTest.cancels)).toEqual(["wav-1"]);
  await page.evaluate(() => {window.historyTest.startError="conflict";});
  await retry.click();
  await expect(root.getByRole("alert")).toContainText("The recording changed");
  await page.evaluate(() => {window.historyTest.startError="raw_error_103";});
  await retry.click();
  await expect(root.getByRole("alert")).toContainText("Export failed");
  await expect(root).not.toContainText("raw_error_103");
  expect(await root.locator('[data-slot="list-table"] table').evaluate(el => el.scrollWidth <= el.parentElement.clientWidth)).toBe(true);
  await page.evaluate(() => {window.historyTest.startError=null;window.historyTest.job.status="succeeded";});
  await retry.click();
  await expect(root.getByRole("button",{name:"Export WAV again"})).toBeVisible();
});

test("find chapter recordings outside recent tasks, excluding stale, missing and pending takes",async ({page}) => {
  const root = await openExports(page);
  const {id,title} = await page.evaluate(async () => {
    const {commands} = await import("/src/lib/bindings.ts");
    const h=window.historyTest;
    h.inspect = [];
    const project=await commands.localProjectSnapshot("fixture-project");
    const selected=project.chapters.at(-1);
    const status=commands.chapterAudioStatus;
    commands.chapterAudioStatus=async (projectId,chapterId,mode,runId,completeOnly)=>{
      if(chapterId!==selected.id || runId || !completeOnly)return status(projectId,chapterId,mode,runId,completeOnly);
      h.inspect.push([chapterId,mode]);
      return {
        run:{...h.run,chapterId,mode,status:"succeeded",id:"older-"+mode,adoption:mode==="narrator"?"adopted":"pending"},
        arrangement:{runId:"older-"+mode,revision:0,pauses:[],canUndo:false,stale:h.disallow==="stale"},
        units:[{index:0,status:"done",durationMs:1700,mediaId:h.disallow==="gap"?null:"media-01"}],
      };
    };
    return selected;
  });
  const input=root.getByRole("combobox",{name:"查找章节"});
  const find=async()=>{
    await input.fill(title);
    await page.getByRole("option",{name:title,exact:true}).first().click();
    await expect(root.getByRole("heading")).toHaveText("本章成品");
  };
  const clear=async()=>{
    await root.getByRole("button",{name:"清除选择"}).click();
    await expect(root.locator("tbody tr")).toHaveCount(5);
  };
  await find();
  await expect(root.locator("tbody tr")).toHaveCount(1);
  await root.getByRole("button",{name:"导出 WAV",exact:true}).click();
  await expect(root.getByRole("button",{name:"取消导出"})).toBeVisible();
  await root.getByRole("button",{name:"取消导出"}).click();
  await expect(root.getByRole("button",{name:"重试导出 WAV"})).toBeVisible();
  expect(await page.evaluate(() => window.historyTest.exports)).toEqual([["fixture-project","older-narrator"]]);
  expect(await page.evaluate(() => [...new Set(window.historyTest.inspect.map(JSON.stringify))].map(s=>JSON.parse(s)))).toEqual([[id,"narrator"],[id,"multi_role"]]);
  for (const reason of ["gap","stale"]) {
    await clear();
    await page.evaluate(reason=>{window.historyTest.disallow=reason;},reason);
    await find();
    await expect(root.getByText("本章还没有可导出的录音")).toBeVisible();
    await expect(root.getByRole("button",{name:/导出 WAV/})).toHaveCount(0);
  }
  await clear();
});

test("a running export remains cancellable while another chapter is selected", async ({page}) => {
  const root = await openExports(page);
  await page.evaluate(async () => {
    const {commands} = await import("/src/lib/bindings.ts");
    const h = window.historyTest;
    const status=commands.chapterAudioStatus;
    const project=await commands.localProjectSnapshot("fixture-project");
    const filterId=project.chapters.at(-1).id;
    commands.chapterAudioStatus = async (...args) => args[1]===filterId && args[4] ? null : status(...args);
    commands.chapterAudioExportCancel = async (id) => { h.cancels.push(id); };
  });
  await root.getByRole("button",{name:"导出 WAV", exact:true}).click();
  await expect(root.getByRole("button",{name:"取消导出"})).toBeVisible();
  await root.getByRole("combobox",{name:"查找章节"}).click();
  await page.getByRole("option").last().click();
  await expect(root.getByText("本章还没有可导出的录音")).toBeVisible();
  await expect(root.getByText("正在导出 河上.wav")).toBeVisible();
  await root.getByRole("button",{name:"取消导出"}).click();
  await expect(root.getByRole("button",{name:"正在取消…"})).toBeDisabled();
  await root.getByRole("button",{name:"清除选择"}).click();
  await expect(root.locator("tbody tr")).toHaveCount(5);
  await expect(root.getByRole("button",{name:"正在取消…"})).toBeDisabled();
  await page.evaluate(() => {window.historyTest.job.status = "cancelled";});
  await expect(root.getByRole("button",{name:"重试导出 WAV"})).toBeVisible();
  expect(await page.evaluate(() => window.historyTest.cancels)).toEqual(["wav-1"]);
});

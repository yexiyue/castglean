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
    const list = page.getByRole("main").getByRole("list");
    const heading = page.getByRole("main").getByRole("heading");
    await expect(heading).toHaveCount(1);
    await expect(heading).toHaveText(en ? "Recent production" : "最近制作");
    await expect.poll(async () => {
      const title = await heading.boundingBox();
      const row = await list.getByRole("listitem").first().boundingBox();
      return title && row ? Math.abs(title.x - row.x - 8) : Infinity;
    }).toBeLessThan(2);
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow","25");
    await expect(list).toContainText("2:03");
    await expect(list).not.toContainText("internal exception");
    await expect(list.getByRole("button")).toHaveCount(4);
    await expect(list.getByText(en ? "Chapter removed" : "章节已移除")).toBeVisible();
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.evaluate(() => {
      const {run, update} = window.historyTest;
      update({ ...run, completedUnits: 8, revision: 6 });
      update({ ...run, completedUnits: 3, revision: 4 });
      update({ ...run, projectId: "other", completedUnits: 10, revision: 7 });
    });
    await expect(list.getByRole("progressbar")).toHaveAttribute("aria-valuenow","75");
    await list.getByRole("button").first().press("Enter");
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
  await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(5);
  await expect(page.getByRole("main")).not.toContainText("test IPC error");
  await page.evaluate(() => {window.historyTest.failed=false;});
  await retry.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

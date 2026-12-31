import { expect, test } from "@playwright/test";

test("one listen action starts narration and requests audio without an analysis task", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const listen = page.getByRole("button", {name:"开始听",exact:true});
  await expect(listen).toBeEnabled();
  await expect(page.locator('[data-action="chapter-audio-primary"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="playback-actions"]')).not.toContainText("开始听");
  await listen.click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_playback").length)).toBeGreaterThan(0);
  const calls = await page.evaluate(()=>window.fixture.calls);
  expect(calls.filter(c=>c.command==="chapter_audio_start").map(c=>c.args.input.mode)).toEqual(["narrator"]);
  expect(calls.filter(c=>c.command==="agent_start")).toHaveLength(0);
});

test("prepares a missing narrator and continues the original listening request", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1");
  await page.getByRole("button",{name:/准备旁白.*Kokoro/}).click();
  const dialog = page.getByRole("dialog", { name: "准备旁白" });
  await expect(dialog).toContainText("Kokoro");
  await expect(dialog).toContainText("/synthetic/cache");
  await dialog.getByRole("button",{name:"下载并开始听"}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start").length)).toBe(1);
});

test("storage failure keeps listening idle and offers retry", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&modelSpaceFailure=1");
  await page.getByRole("button",{name:/准备旁白.*Kokoro/}).click();
  await page.getByRole("button",{name:/下载并开始听/}).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("可用空间不足");
  await expect(page.getByRole("button",{name:"下载并开始听"})).toBeDisabled();
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start"))).toHaveLength(0);
});

test("the missing narrator gives one next step and closing the plan restores keyboard focus", async ({page})=>{
  await page.setViewportSize({ width: 928, height: 620 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1");
  const prepare = page.getByRole("button", { name: /准备旁白.*Kokoro/ });
  await expect(page.locator('[data-slot="playback-status"]')).toContainText(/需下载 1 kB.*Kokoro/);
  await expect(page.getByRole("button", { name: "选择旁白音色" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "本书音频设置" })).toBeEnabled();
  await prepare.press("Enter");
  await expect(page.getByRole("dialog").getByText("1 kB").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prepare).toBeFocused();
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>["prepare_model","chapter_audio_start"].includes(c.command)))).toHaveLength(0);
});

test("an unreadable plan can retry in place and known insufficient space blocks the request", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1&planReadFailure=1&planShort=1");
  await page.getByRole("button", { name: /准备旁白.*Kokoro/ }).click();
  const dialog = page.getByRole("dialog", { name:"准备旁白" });
  await expect(dialog.getByRole("alert")).toContainText("无法读取下载计划");
  await dialog.getByRole("button",{name:"重新读取"}).click();
  await expect(dialog.getByRole("alert")).toContainText("可用空间不足");
  await expect(dialog.getByRole("button",{name:"下载并开始听"})).toBeDisabled();
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="prepare_model"))).toHaveLength(0);
});

test("a revised narrator plan requires a second confirmation with the new size and fingerprint", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1&planChange=1");
  await page.getByRole("button",{name:/准备旁白.*Kokoro/}).click();
  const dialog = page.getByRole("dialog", { name: "准备旁白" });
  const accept = dialog.getByRole("button",{name:"下载并开始听"});
  await accept.click();
  await expect(dialog.getByRole("alert")).toContainText("重新确认");
  await expect(dialog).toContainText("2.5 MB");
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start"))).toHaveLength(0);
  await accept.click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start").length)).toBe(1);
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="prepare_model").map(c=>c.args.fingerprint))).toEqual(["fixture","new-plan"]);
});

test("first-run recommendation explains when the cache volume lacks space", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1&recommendationDiskBlock=1");
  await expect(page.getByText("模型缓存卷的可用空间不足。")).toBeVisible();
  await expect(page.getByRole("button", { name: /准备旁白/ })).toHaveCount(0);
  await page.getByRole("link", { name: "查看模型中心" }).click();
  // 模型中心不再有页顶推荐面板：阻碍原因写在工具栏下方的一行说明里。
  const blocked = page.locator('[data-slot="model-recommendation-blocked"]');
  await expect(blocked).toHaveText(/模型缓存卷的可用空间不足。/);
  await expect(page.getByRole("region", { name: "本机模型推荐" })).toHaveCount(0);
});

async function beginPreparation(page) {
  await page.setViewportSize({width:936,height:640});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1&deferNarratorDownload=1");
  await page.getByRole("button", {name:/准备旁白.*Kokoro/}).click();
  await page.getByRole("dialog").getByRole("button", {name:"下载并开始听"}).click();
  const meter = page.locator('[data-slot="playback-status"]').getByRole("progressbar");
  await expect(meter).toHaveAttribute("data-slot","circular-progress");
  await expect(meter).toHaveAttribute("aria-valuetext","25%");
  await expect(meter).toHaveAccessibleName("Kokoro · 下载中");
  return {
    meter,
    update: state=>page.evaluate((state)=>window.fixture.setNarratorResource(state),state),
    starts: ()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start").length),
    downloads: ()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="prepare_model").length),
  };
}

test("the playback ring tracks unknown counts, stalls, a new phase and completion", async ({page})=>{
  const {meter,update,starts,downloads}=await beginPreparation(page);
  await update({Downloading:{downloaded_bytes:340,total_bytes:null,stalled:false}});
  await expect(meter).not.toHaveAttribute("aria-valuenow",/.+/);
  await expect(meter.locator("svg")).toHaveCSS("animation-name","none");
  await update({Downloading:{downloaded_bytes:340,total_bytes:1000,stalled:true,bytes_per_second:300,remaining_seconds:2}});
  await expect(meter).toHaveAttribute("aria-valuetext","34%");
  await expect(meter).toHaveAccessibleName("Kokoro · 下载中");
  await expect(meter).not.toHaveAttribute("data-paused","true");
  const activity = {phase:"Verifying",durable_bytes:1000,verified_bytes:240,verification_total:1000};
  await update({Downloading:{downloaded_bytes:1000,total_bytes:1000,activity}});
  await expect(meter).toHaveAccessibleName("Kokoro · 校验中");
  await expect(meter).toHaveAttribute("aria-valuetext","24%");
  await update({Downloading:{downloaded_bytes:1000,total_bytes:1000,activity:{...activity,phase:"Publishing"}}});
  await expect(meter).toHaveAccessibleName("Kokoro · 发布中");
  await update({Downloading:{downloaded_bytes:1000,total_bytes:1000,stalled:false}});
  await expect(meter).toHaveAccessibleName(/正在完成下载/);
  expect(await starts()).toBe(0);
  await update({Preparing:{phase:"Verifying",component:"files",completed:1,total:4}});
  await expect(meter).toHaveAccessibleName("Kokoro · 校验中");
  await expect(meter).toHaveAttribute("aria-valuetext","25%");
  expect(await starts()).toBe(0);
  await update("Ready");
  await expect.poll(starts).toBe(1);
  expect(await downloads()).toBe(1);
});

test("cancelling autoplay keeps the download, and choosing play when ready never starts a second download",async({page})=>{
  const {meter,update,downloads,starts}=await beginPreparation(page);
  const cancel=page.getByRole("button",{name:"取消开听"});
  await expect(cancel).toHaveAccessibleDescription("取消自动开听，下载会继续。");
  await cancel.click();
  await expect(meter).toHaveAttribute("aria-valuetext","25%");
  await page.getByRole("button",{name:"就绪后开听"}).click();
  await cancel.click();
  await update("Ready");
  await expect(page.getByRole("button",{name:"开始听",exact:true})).toBeEnabled();
  expect(await starts()).toBe(0);
  expect(await downloads()).toBe(1);
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>/cancel_model|pause_model/.test(c.command)))).toEqual([]);
});

test("a paused download releases autoplay and is never announced as a failure",async({page})=>{
  const {meter,update,starts}=await beginPreparation(page);
  await update({Paused:{downloaded_bytes:260,total_bytes:1000,current_file:"test.bin"}});
  await expect(meter).toHaveAccessibleName("Kokoro · 已暂停");
  await expect(meter).toHaveAttribute("aria-valuetext","26%");
  await expect(page.getByRole("button",{name:/继续准备.*Kokoro/})).toBeEnabled();
  await expect(page.getByText("准备失败，请重试。")).toHaveCount(0);
  await update("Ready");
  await expect(page.getByRole("button",{name:"开始听",exact:true})).toBeEnabled();
  expect(await starts()).toBe(0);
});

test("changing chapter while preparing narration retires the start request",async({page})=>{
  const {update,starts}=await beginPreparation(page);
  await page.getByRole("button",{name:"下一章",exact:true}).click();
  await expect(page.getByRole("button",{name:"取消开听"})).toHaveCount(0);
  await update("Ready");
  await expect(page.getByRole("button",{name:"开始听",exact:true})).toBeEnabled();
  expect(await starts()).toBe(0);
});

import { expect, test } from "@playwright/test";

test("one listen action starts narration and requests audio without an analysis task", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const listen = page.getByRole("button", {name:"开始听",exact:true});
  await expect(listen).toBeEnabled();
  await listen.click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_playback").length)).toBeGreaterThan(0);
  const calls = await page.evaluate(()=>window.fixture.calls);
  expect(calls.filter(c=>c.command==="chapter_audio_start").map(c=>c.args.input.mode)).toEqual(["narrator"]);
  expect(calls.filter(c=>c.command==="agent_start")).toHaveLength(0);
});

test("prepares a missing narrator and continues the original listening request", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&listenDownload=1");
  await page.getByRole("button",{name:/准备旁白.*Kokoro/}).click();
  await page.getByRole("button",{name:/下载并开始听.*Kokoro/}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start").length)).toBe(1);
});

test("storage failure keeps listening idle and offers retry", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&modelSpaceFailure=1");
  await page.getByRole("button",{name:/准备旁白.*Kokoro/}).click();
  await page.getByRole("button",{name:/下载并开始听/}).click();
  await expect(page.getByText("准备失败，请重试。")).toBeVisible();
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start"))).toHaveLength(0);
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

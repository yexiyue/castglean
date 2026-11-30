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
  await page.getByRole("button",{name:"准备旁白音色"}).click();
  await page.getByRole("button",{name:/下载并开始听.*Kokoro/}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start").length)).toBe(1);
});

test("storage failure keeps listening idle and offers retry", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&modelSpaceFailure=1");
  await page.getByRole("button",{name:"准备旁白音色"}).click();
  await page.getByRole("button",{name:/下载并开始听/}).click();
  await expect(page.getByText("准备失败，请重试。")).toBeVisible();
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="chapter_audio_start"))).toHaveLength(0);
});

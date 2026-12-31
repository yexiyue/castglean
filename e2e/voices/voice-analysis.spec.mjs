import { expect, test } from "@playwright/test";
const base = "/voices?fixture=desktop&library=library&traits&manyVoices=1";
for(const [locale,theme,width] of [["zh","light",1180],["en","dark",760]]) {
  test(`batch analysis keeps edited descriptions and supports search (${locale})`, async ({page})=>{
    const en=locale==="en";
    await page.setViewportSize({width,height:720});
    await page.goto(base+`&locale=${locale}&theme=${theme}`);
    const button=name=>page.getByRole("button",{name,exact:true});
    await button(en?"Select":"选择").click();
    await button(en?"Select all":"全选").click();
    await button(en?"Analyze voices":"分析音色").click();
    await expect(page.getByText(/有 1 个音色未能分析|Recordings left unanalyzed \(1\)/)).toBeVisible();
    await button(en?"Done":"完成").click();
    await page.getByRole("searchbox",{name:en?"Search Voice Library":"搜索音色库"}).fill(en?"Steady intonation":"语调平稳");
    await expect(page.getByRole("button",{name:/查看音色「|View voice “/})).toHaveCount(2);
    await page.getByRole("button",{name:/查看音色「山风」|View voice “山风”/}).click();
    const line=page.locator('[data-slot="voice-analysis"]');
    await expect(line).toContainText("182 Hz");
    await expect(line).toContainText("30–39");
    await expect(page.locator('[data-slot="voice-properties"]').getByRole("textbox")).toHaveValue("柔和的讲述声");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="analyze_library_voices").length)).toBe(1);
    await page.screenshot({path:`/tmp/cg-traits-${locale}.png`});
  });
}
test("official analysis is searchable before download and uncertain labels stay absent",async({page})=>{
  await page.goto(base+"&officialFixture=1");
  await page.getByRole("button",{name:"获取官方音色"}).click();
  await page.getByLabel("搜索官方音色").fill("语调起伏大");
  const row=page.getByRole("dialog").locator('[data-slot="voice-analysis"]');
  await expect(row).toContainText("115 Hz");
  await expect(row).not.toContainText(/岁|男声|女声/);
  expect(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="analyze_library_voices"))).toBe(false);
});

test("measurements work without models and optional classifiers open in the model center", async ({page})=>{
  await page.setViewportSize({width:760,height:720});
  await page.goto(base+"&noClassifiers");
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("选择").click();
  await button("全选").click();
  await button("分析音色").click();
  await expect(page.getByText(/有 1 个音色未能分析/)).toBeVisible();
  await expect(page.getByText(/182 Hz/).first()).toBeVisible();
  await expect(page.getByText(/30–39/)).toHaveCount(0);
  expect(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="prepare_model"))).toBe(false);
  await button("分析模型").click();
  await expect(page.getByRole("menuitem")).toHaveCount(2);
  await expect(page.getByRole("menuitem",{name:"声音性别 · 未下载"})).toBeVisible();
  await page.getByRole("menuitem",{name:"听感年龄 · 未下载"}).click();
  const dialog=page.getByRole("dialog",{name:"Speaker Age"});
  await expect(dialog).toContainText("听感年龄");
  await expect(dialog).not.toContainText("情绪分类");
  await expect(dialog).not.toContainText("声音能力");
  await page.keyboard.press("Escape");
  await page.getByRole("searchbox",{name:"搜索模型"}).fill("声音性别");
  await expect(button("Speaker Gender")).toBeVisible();
  await expect(button("Speaker Age")).toHaveCount(0);
  await page.getByRole("tab",{name:"语音合成"}).click();
  await expect(button("Speaker Gender")).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("encoder alone links to the separately downloadable reference library",async ({page})=>{
  await page.setViewportSize({width:760,height:720});
  await page.goto(base+"&ecapa&encoderOnly");
  for(const name of ["选择","全选"]) await page.getByRole("button",{name,exact:true}).click();
  await page.getByRole("link",{name:"真人声线特征库 · 未下载"}).click();
  const dialog=page.getByRole("dialog",{name:"AISHELL-3"});
  await expect(dialog).toContainText("真人声线特征库");
  await expect(dialog).toContainText("ECAPA-TDNN");
  expect(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="prepare_model"))).toBe(false);
});

test("paired resources enable incremental voice comparison",async({page})=>{
  await page.goto(base+"&ecapa");
  for(const name of ["选择","全选","分析音色"]) await page.getByRole("button",{name,exact:true}).click();
  await expect(page.getByText(/声线偏年轻/).first()).toBeVisible();
  expect(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="prepare_model"))).toBe(false);
});

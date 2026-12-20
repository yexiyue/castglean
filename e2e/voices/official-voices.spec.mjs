import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("official catalog keeps preview separate from import and excludes installed assets", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:1040,height:760}});
  page.setDefaultTimeout(12000);
  const url = "/voices?fixture=desktop&library=official";
  await page.goto(url);
  await page.getByText("当前版本暂无已发布的官方音色。").waitFor();
  await page.goto(url+"&officialFixture=1&voiceImportForm=1&audio=1");
  await page.getByText("已在音色库中").waitFor();
  const search = page.getByLabel("搜索官方音色");
  await search.fill("海潮");
  await page.getByRole("button",{name:"试听「海潮」"}).click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "official_voice_preview"));
  await search.fill("");
  await page.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/仅供本地测试/).waitFor();
  assert.equal(await dialog.getByText(/仅供本地测试/).count(), 1);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "official_voice_packages")),false);
  await dialog.getByRole("button",{name:/下载并检查/}).click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "inspect_voice_packages"));
  const requests = await page.evaluate(() => window.fixture.calls.filter(c => c.command === "official_voice_packages"));
  assert.deepEqual(requests.map(r => r.args.ids),[["narrator-01","narrator-02"]]);
  await page.goto(url+"&locale=en&theme=dark&officialFixture=1");
  await page.getByText("In your library").waitFor();
  await page.screenshot({path:"/tmp/cg-official.png"});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
});

test("offline package request can be retried and cancelled without an import", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({ viewport:{width:900,height:660} });
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=official&officialFixture=1&voiceImportForm=1&offlineOfficial=1&holdOfficial=1");
  await page.getByRole("listitem").filter({hasText:"海潮"}).getByRole("button",{name:/下载/}).click();
  const dialog = page.getByRole("dialog");
  const start = dialog.getByRole("button",{name:/下载并检查/});
  await start.click();
  await dialog.getByText(/下载未完成/).waitFor();
  await start.click();
  await dialog.getByRole("button",{name:"取消下载"}).click();
  await start.waitFor();
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "inspect_voice_packages" || c.command === "import_voice_entries")),false);
  await start.click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "inspect_voice_packages"));
  const calls = await page.evaluate(() => window.fixture.calls.filter(c=>c.command==="official_voice_packages"));
  assert.deepEqual(calls.map(c=>c.args.ids), Array(3).fill(["narrator-02"]));
  assert.equal(new Set(calls.map(c=>c.args.request)).size,3);
});

test("a partial import refreshes installed voices and shows individual results", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:1100,height:780}});
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=official&officialFixture=1&voiceImportForm=1&partialOfficial=1");
  await page.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button",{name:/下载并检查/}).click();
  await dialog.getByRole("button",{name:"导入所选音色"}).click();
  await dialog.waitFor({state:"hidden"});
  await page.getByText(/新导入 1 .*失败 1/).waitFor();
  await page.getByRole("listitem").filter({hasText:"山风"}).getByText("已在音色库中").waitFor();
  await page.getByRole("button",{name:"查看每个音色的结果"}).click();
  await page.getByRole("dialog").getByText(/海潮 · 失败/).waitFor();
});

test("official progress is request scoped and separates bytes from verification", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:790,height:500},reducedMotion:"reduce"});
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=official&officialFixture=1&voiceImportForm=1&streamOfficial=1&cachedOfficial=1");
  await page.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog");
  const footer = dialog.locator("[data-slot=dialog-footer]");
  const start = footer.getByRole("button",{name:/下载并检查/});
  const cancel = footer.getByRole("button",{name:"取消下载"});
  const bar = footer.getByRole("progressbar");
  assert.equal(await footer.getByRole("button",{name:"导入所选音色"}).count(),0);
  await start.click();
  await cancel.waitFor();
  const send = (index, event) => page.evaluate(({index,event}) => window.fixture.officialChannels[index].onmessage(event), {index,event});
  await send(0, {stage:"retrieving",index:1,packages:2,bytes:32000,total:128000});
  await footer.getByText("25%",{exact:true}).waitFor();
  assert.equal(await bar.getAttribute("aria-valuemax"), "128000");
  await cancel.click();
  await start.waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="release_voice_selection").length),1);
  assert.equal(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="inspect_voice_packages")),false);
  await start.click();
  await cancel.waitFor();
  await send(1, {stage:"retrieving",index:2,packages:2,bytes:96000,total:128000});
  await send(0, {stage:"verifying",checked:2,packages:2});
  await footer.getByText("75%",{exact:true}).waitFor();
  assert.equal(await bar.getAttribute("aria-valuenow"), "96000");
  await send(1, {stage:"verifying",checked:1,packages:2});
  await footer.getByText("50%",{exact:true}).waitFor();
  assert.equal(await bar.getAttribute("aria-label"), "校验音色包");
  assert.equal(await bar.getAttribute("aria-valuemax"),"2");
  assert.ok(await footer.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight && el.scrollWidth<=el.clientWidth));
  await page.evaluate(()=>window.fixture.finishOfficial());
  await footer.getByRole("button",{name:"导入所选音色"}).waitFor();
  assert.equal(await bar.count(),0);
  assert.equal(await start.count(),0);
  assert.equal(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="import_voice_entries")), false);
});

for (const [locale,theme,width] of [["zh","light",380],["en","dark",720]]) {
  test("a full edition shows shared terms once before download in "+locale, async ({flowBrowser}) => {
    const page = await flowBrowser.newPage({ viewport:{width,height:500} });
    await page.goto("/voices?fixture=desktop&library=official&officialFixture=1&voiceImportForm=1&voiceEdition=1&locale="+locale+"&theme="+theme);
    const shared = page.getByRole("button",{name:/来源与使用条件|Source and usage|Source and terms/i});
    await shared.click();
    const terms = locale === "zh" ? /须署名 CastGlean/ : /Credit CastGlean/;
    await page.getByText(terms).waitFor();
    await shared.click();
    await page.getByRole("button",{name:/下载筛选结果|Download matching voices/i}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(terms).waitFor();
    assert.equal(await dialog.getByText(terms).count(),1);
    assert.equal(await dialog.getByRole("listitem").count(),22);
    assert.equal(await dialog.evaluate((el)=>el.scrollWidth <= el.clientWidth+1),true);
    assert.equal(await dialog.getByText(terms).evaluate((el) => {
      const rect=el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }),true);
    assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "official_voice_packages")),false);
    await page.close();
  });
}

test("identical text with different owners retains each credit in the download dialog", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage();
  await page.goto("/voices?fixture=desktop&library=official&officialFixture=1&voiceImportForm=1&mixedTerms=1");
  await page.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("listitem").filter({hasText:"山风"}).getByText(/测试录音 · 仅供本地测试/).waitFor();
  await dialog.getByRole("listitem").filter({hasText:"海潮"}).getByText(/第二来源 · 仅供本地测试/).waitFor();
  await page.close();
});

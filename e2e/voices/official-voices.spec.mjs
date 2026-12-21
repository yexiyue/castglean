import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

async function openCatalog(page) {
  await page.getByRole("button", { name: /获取官方音色|Get official voices/i }).click();
  const dialog = page.getByRole("dialog", { name: /官方音色目录|Official Voice Catalog/i });
  await dialog.waitFor();
  return dialog;
}

test("official catalog keeps preview separate from import and excludes installed assets", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:1040,height:760}});
  page.setDefaultTimeout(12000);
  const url = "/voices?fixture=desktop&library=library";
  await page.goto(url);
  let catalog = await openCatalog(page);
  await catalog.getByText("当前版本暂无已发布的官方音色。").waitFor();
  await page.goto(url+"&officialFixture=1&voiceImportForm=1&audio=1");
  catalog = await openCatalog(page);
  await catalog.getByText("已在音色库中").waitFor();
  const search = catalog.getByLabel("搜索官方音色");
  await search.fill("海潮");
  await catalog.getByRole("button",{name:"试听「海潮」"}).click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "official_voice_preview"));
  await search.fill("");
  await catalog.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog", { name: /导入音色包/ });
  await dialog.getByText(/仅供本地测试/).waitFor();
  assert.equal(await dialog.getByText(/仅供本地测试/).count(), 1);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "official_voice_packages")),false);
  await dialog.getByRole("button",{name:/下载并检查/}).click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "inspect_voice_packages"));
  const requests = await page.evaluate(() => window.fixture.calls.filter(c => c.command === "official_voice_packages"));
  assert.deepEqual(requests.map(r => r.args.ids),[["narrator-01","narrator-02"]]);
  await page.goto(url+"&locale=en&theme=dark&officialFixture=1");
  catalog = await openCatalog(page);
  await catalog.getByText("In your library").waitFor();
  await page.screenshot({path:"/tmp/cg-official.png"});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
});

test("offline package request can be retried and cancelled without an import", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({ viewport:{width:900,height:660} });
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1&offlineOfficial=1&holdOfficial=1");
  const catalog = await openCatalog(page);
  await catalog.getByRole("listitem").filter({hasText:"海潮"}).getByRole("button",{name:/下载/}).click();
  const dialog = page.getByRole("dialog", { name: /导入音色包/ });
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

test("a partial import keeps one record with only non-zero counts", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:1100,height:780}});
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1&partialOfficial=1");
  const catalog = await openCatalog(page);
  await catalog.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog", { name: /导入音色包/ });
  await dialog.getByRole("button",{name:/下载并检查/}).click();
  // 提示节点也带 dialog 角色：提交后只等导入按钮消失，不再按角色找对话框。
  const submit = dialog.getByRole("button",{name:"导入所选音色"});
  await submit.click();
  await submit.waitFor({state:"hidden"});
  await catalog.getByText("新导入 1 · 失败 1",{exact:true}).waitFor();
  assert.equal(await catalog.getByText(/已存在 0|跳过 0|取消 0|未执行 0/).count(),0);
  // 检查是导入的前一步：提交后不再留第二条记录，也没有迟到的成功提示。
  assert.equal(await catalog.getByRole("heading",{name:"检查音色包"}).count(),0);
  assert.equal(await catalog.getByRole("button",{name:"关闭结果"}).count(),1);
  assert.equal(await page.getByText(/已导入 \d+ 个音色/).count(),0);
  await catalog.getByRole("listitem").filter({hasText:"山风"}).getByText("已在音色库中").waitFor();
  const results = catalog.getByRole("button",{name:"查看每个音色的结果"});
  assert.ok((await results.boundingBox()).width < 200, "逐项入口保持内容宽度");
  await results.click();
  await page.getByRole("dialog", { name: /查看每个音色的结果/ }).getByText(/海潮 · 失败/).waitFor();
  await page.keyboard.press("Escape");
  // 关闭结果不重挂页面：工具栏和列表还是原来的元素。
  await catalog.getByLabel("搜索官方音色").evaluate((el) => { el.dataset.kept = "1"; });
  await catalog.getByRole("button",{name:"关闭结果"}).click();
  await catalog.getByRole("button",{name:"关闭结果"}).waitFor({state:"hidden"});
  assert.equal(await page.locator("[data-kept=\"1\"]").count(),1);
});

test("a full import leaves no record behind and confirms with a toast", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:1100,height:780}});
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1&fullOfficial=1");
  const catalog = await openCatalog(page);
  await catalog.getByText("已在音色库中",{exact:true}).waitFor();
  await catalog.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog", { name: /导入音色包/ });
  await dialog.getByRole("button",{name:/下载并检查/}).click();
  // 提示节点也带 dialog 角色：提交后只等导入按钮消失，不再按角色找对话框。
  const submit = dialog.getByRole("button",{name:"导入所选音色"});
  await submit.click();
  await submit.waitFor({state:"hidden"});
  const notice = page.getByRole("region",{name:"通知"});
  await notice.getByText("已导入 2 个音色",{exact:true}).waitFor();
  assert.equal(await catalog.getByRole("button",{name:"关闭结果"}).count(),0);
  assert.equal(await catalog.getByRole("button",{name:/下载/}).count(),0);
  assert.equal(await catalog.getByRole("heading",{name:/导入音色|检查音色包/}).count(),0);
  // 全部安装后不再逐行标注，读屏文案仍在。
  const labels = catalog.getByText("已在音色库中",{exact:true});
  assert.equal(await labels.count(),3);
  assert.ok(await labels.evaluateAll((els) => els.every((el) => el.classList.contains("sr-only"))));
  // 刷新后工具栏没有被重挂。
  await catalog.getByLabel("搜索官方音色").evaluate((el) => { el.dataset.kept = "1"; });
  await page.waitForFunction(() => window.fixture.officialImported);
  await page.locator("[data-kept=\"1\"]").waitFor();
});

test("an import that already succeeded before the page loaded gets no record or toast", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage();
  await page.goto("/voices?fixture=desktop&library=library&inspectors=1&settledImport=1");
  await page.getByRole("tab",{name:/音色库|预置音色/}).first().waitFor();
  // 等首次任务快照落地并留出一帧：此时既不该有记录，也不该冒出迟到的提示。
  await page.waitForFunction(() => window.fixture.calls.some((c) => c.command === "voice_transfer_tasks"));
  await page.waitForTimeout(800);
  assert.equal(await page.getByRole("region",{name:"通知"}).innerText(),"");
  assert.equal(await page.getByRole("button",{name:"关闭结果"}).count(),0);
  assert.equal(await page.getByText("新导入",{exact:false}).count(),0);
  await page.close();
});

test("official progress is request scoped and separates bytes from verification", async ({flowBrowser}) => {
  const page = await flowBrowser.newPage({viewport:{width:790,height:500},reducedMotion:"reduce"});
  page.setDefaultTimeout(10000);
  await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1&streamOfficial=1&cachedOfficial=1");
  const catalog = await openCatalog(page);
  await catalog.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog", { name: /导入音色包/ });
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
    await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1&voiceEdition=1&locale="+locale+"&theme="+theme);
    const catalog = await openCatalog(page);
    // 共享说明收在工具栏的说明图标里：不占列表行，也不随筛选出现或消失。
    const shared = catalog.getByRole("button",{name:/来源与使用条件|Source and terms/i});
    const terms = locale === "zh" ? /须署名 CastGlean/ : /Credit CastGlean/;
    await catalog.getByRole("listitem").first().waitFor();
    assert.equal(await page.getByText(terms).count(),0);
    const search = catalog.getByLabel(locale === "zh" ? "搜索官方音色" : "Search official voices");
    await search.fill("配音 1");
    assert.equal(await shared.count(),1);
    await search.fill("");
    await shared.hover();
    await page.getByText(terms).waitFor();
    assert.ok(await shared.evaluate((el) => el.getBoundingClientRect().height <= 40));
    await page.mouse.move(2, 2);
    await page.getByText(terms).waitFor({state:"hidden"});
    await shared.focus();
    await page.keyboard.press("Enter");
    await page.getByText(terms).waitFor();
    await page.keyboard.press("Escape");
    await page.getByText(terms).waitFor({state:"hidden"});
    await catalog.getByRole("button",{name:/下载筛选结果|Download matching voices/i}).click();
    const dialog = page.getByRole("dialog", { name: /导入音色包|Import voice bundle/i });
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
  await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1&mixedTerms=1");
  const catalog = await openCatalog(page);
  await catalog.getByRole("button",{name:"下载筛选结果（2）"}).click();
  const dialog = page.getByRole("dialog", { name: /导入音色包/ });
  await dialog.getByRole("listitem").filter({hasText:"山风"}).getByText(/测试录音 · 仅供本地测试/).waitFor();
  await dialog.getByRole("listitem").filter({hasText:"海潮"}).getByText(/第二来源 · 仅供本地测试/).waitFor();
  await page.close();
});

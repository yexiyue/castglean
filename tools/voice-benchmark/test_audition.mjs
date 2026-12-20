// All choices stay in a disposable browser context. They are never listening evidence.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "@playwright/test";

const [file, capture] = process.argv.slice(2);
assert(file, "Specify an extracted offline index");
const html = await readFile(file,"utf8");
assert(!/qwen|moss|kokoro|voxcpm|N1-a|narrator-01|readback|transcribed|sha256/i.test(html));
const source = pathToFileURL(file).href;
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  const dark = engine === webkit;
  try {
    const context = await browser.newContext({
      offline: true, acceptDownloads: true,
      colorScheme: dark ? "dark" : "light", viewport: {width: 1060,height: 720},
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on("pageerror", e=>errors.push(e.message));
    page.on("request", req=>{
      if (/^https?:/.test(req.url())) errors.push(req.url());
    });
    const get=id=>page.locator("#"+id);
    const label=name=>page.getByRole("button",{name,exact:true});
    const click=id=>get(id).click();
    async function enter(name="QA_1") {
      await get("alias").fill(name);
      await get("alias").press("Enter");
      await get("role").waitFor();
    }
    async function exported(id="export") {
      const pending=page.waitForEvent("download");
      await click(id);
      const transfer=await pending;
      const result=JSON.parse(await readFile(await transfer.path(),"utf8"));
      await transfer.delete();
      return result;
    }
    function saved(record) {
      return page.evaluate(r=>JSON.parse(localStorage.getItem([r.kind,r.batch,r.reviewer].join("/"))),record);
    }
    async function submit(record) {
      await get("file").setInputFiles({
        name:"test.json", mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify(record)),
      });
    }
    async function fits() {
      assert(await page.evaluate(()=>[document.documentElement,
        document.querySelector("#scroll"),document.querySelector("main")]
        .every(el=>el.scrollWidth<=el.clientWidth+1)),"内容超出窗口");
    }
    await page.goto(source);
    await get("alias").fill("bad/id");
    await get("alias").press("Enter");
    assert(await get("invalid").isVisible());
    await enter();
    assert.equal(await get("directory").locator("details").count(),6);
    assert.equal(await get("directory").getByRole("button",{includeHidden:true}).count(),32);
    assert.equal(await get("list").locator(".take").count(),6);
    assert.equal(await get("notice").innerText(),"");
    await fits();
    if (capture) await page.screenshot({path:capture+"-"+engine.name()+".png"});
    // A real, immediate pause interrupts a pending WebKit play promise.
    await get("sequence").evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(()=>player?.audio.readyState >= 1 || !!document.getElementById("notice").textContent);
    assert.equal(await get("sequence").innerText(),"继续连播");
    assert.equal(await get("notice").innerText(),"");
    await page.keyboard.press("Escape");
    await click("sequence");
    await page.waitForFunction(()=>document.querySelector(".take[data-active] .track span")?.offsetWidth>0);
    await click("sequence");
    await label("继续连播").waitFor();
    const seek=page.getByRole("slider",{name:"定位 A"});
    const box=await seek.boundingBox();
    await seek.click({position:{x:box.width*0.51,y:box.height/2}});
    const at=Number(await seek.inputValue());
    assert(at>450 && at<550,"暂停时可点按定位");
    await seek.press("ArrowRight");
    assert(Number(await seek.inputValue())>at,"键盘可调整位置，不能切换角色");
    await label("继续连播").click();
    await label("暂停 B").waitFor({timeout:20000});
    await click("sequence");
    await label("继续连播").waitFor();
    await label("试听 B").click();
    await label("暂停 B").waitFor();
    assert.equal(await page.locator(".take[data-active]").count(),1);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".take[data-active]").count(),0);
    await page.keyboard.press("2");
    await label("暂停 B").waitFor();
    await label("数字").click();
    assert.equal(await page.locator(".take[data-active]").count(),0);
    assert.match(await get("script").innerText(),/七点/);
    await get("lane").selectOption("1");
    await label("试听 A").click();
    await page.waitForFunction(()=>document.querySelector(".take[data-active] .track span")?.offsetWidth>0);
    await label("原声").click();
    assert(await get("lane").isDisabled());
    await label("选择 C").click();
    await click("noteToggle");
    await get("note").fill("QA only");
    await click("next");
    await click("again");
    const draft=await exported();
    assert.equal(draft.answers[0].choice,"C");
    assert.equal(draft.answers[0].note,"QA only");
    assert.equal(draft.answers[1].choice,"again");
    assert.equal(draft.cursor,1);
    await page.reload();
    await enter();
    assert.deepEqual(await exported(),draft);
    await click("switch");
    assert.equal(await get("note").inputValue(),"");
    assert.equal(await get("list").locator(".take").count(),0);
    assert.equal(await get("switch").innerText(),"");
    await enter("QA_2");
    const untouched=await exported();
    assert(untouched.answers.every(a=>!a.choice && !a.note));
    await submit(draft);
    await get("notice").waitFor({state:"visible"});
    assert.deepEqual(await exported(),untouched);
    await click("switch");
    await enter();
    await click("none");
    const changed=await exported();
    assert.equal(changed.answers[1].choice,"none");
    for (const invalid of [{...draft,batch:"wrong"},{...draft,answers:draft.answers.slice(1)},
        {...draft,answers:draft.answers.map((a,i)=>i===0?{...a,choice:"H"}:a)},
        {...draft,answers:draft.answers.map((a,i)=>i===0?{"choice,note":"H"}:a)},
        {...draft,private:"disallowed"}]) {
      await submit(invalid);
      await get("notice").waitFor({state:"visible"});
      assert(await get("restore").isHidden());
      assert.deepEqual(await saved(changed),changed);
    }
    await submit(draft);
    await click("cancel");
    assert.deepEqual(await saved(changed),changed);
    await submit(draft);
    await click("replace");
    assert.deepEqual(await exported(),draft);
    await page.keyboard.press("ArrowRight");
    await click("pending");
    assert.equal((await saved(draft)).cursor,1);
    await page.setViewportSize({width:375,height:670});
    await get("jump").selectOption("4");
    await label("选择 H").waitFor();
    assert.match(await get("shortcuts").textContent(),/1–8/);
    await get("jump").selectOption("5");
    assert.match(await get("shortcuts").textContent(),/1–6/);
    await get("jump").selectOption("4");
    await fits();
    await label("长句").click();
    await fits();
    if (capture) await page.screenshot({path:capture+"-"+engine.name()+"-narrow.png"});
    await get("jump").selectOption("31");
    assert.equal(await get("next").innerText(),"回到未选");
    await click("next");
    assert.equal((await saved(draft)).cursor,1);
    const complete={...draft,answers:draft.answers.map(()=>({choice:"none",note:""}))};
    await submit(complete);
    await click("replace");
    assert.equal(await get("next").innerText(),"导出结果");
    assert.deepEqual(await exported("next"),complete);
    await click("switch");
    await page.evaluate(()=>{
      Object.defineProperty(window, "localStorage", {
        configurable:true, get(){ throw new Error("storage not available"); },
      });
    });
    await enter("QA_3");
    await get("storage").waitFor();
    await label("选择 A").click();
    assert.equal((await exported()).answers[0].choice,"A");
    await label("试听 A").click();
    await label("暂停 A").waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
    assert.equal(await page.locator(".take[data-active]").count(),0);
    await page.evaluate(()=>{
      const Media=window.Audio;
      window.Audio=class extends Media {
        constructor() { super(); }
        play(){ return Promise.reject(new Error("simulated playback failure")); }
      };
    });
    await label("试听 A").click();
    await get("notice").waitFor();
    assert.match(await get("notice").innerText(),/无法播放/);
    assert.equal(await page.locator(".take[data-active]").count(),0);
    assert(await get("storage").isVisible());
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"PASS anonymous playback, role and script changes, restore, isolation, rejection, export, narrow layout");
  } finally {
    await browser.close();
  }
}

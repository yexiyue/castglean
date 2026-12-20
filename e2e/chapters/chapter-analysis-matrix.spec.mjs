import { chapterTask, openRightView } from "../chapter-task.mjs";
import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("chapter-analysis-matrix", async ({ flowBrowser: browser }) => {
try {
 for (const locale of ["zh","en"]) for(const theme of ["light","dark"]) for(const width of [1360,1024]) {
  const page=await browser.newPage({viewport:{width,height:680}});
  page.setDefaultTimeout(90000);
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const en=locale==="en";
  await page.goto(`http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&no-default&locale=${locale}&theme=${theme}`);
  await openRightView(page, "assistant");
  const model=page.getByRole("combobox",{name:en?"Model for the next request":"下次请求使用的模型",exact:true});
  await model.waitFor();
  // Offer model selection first. Analysis becomes available only after selection.
  const suggestions = page.locator('[data-slot="chapter-suggestions"]');
  assert.equal(await suggestions.getByRole("button").count(), 0);
  assert.match(await suggestions.innerText(),en ? /Choose a model/ : /选择助手模型/);
  await model.click();
  await page.getByRole("option", {name:"合成模型",exact:true}).click();
  await (await chapterTask(page, en ? "Analyze chapter characters" : "分析本章角色")).click();
  await page.locator('[data-segment-id]').nth(1).click();
  await openRightView(page, "inspector");
  await page.getByRole("combobox",{name:en?"Speaker":"说话人",exact:true}).waitFor();
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
  assert.deepEqual(errors,[]);
  assert.deepEqual(await page.evaluate(()=>window.fixture.unexpected),[]);
  await page.screenshot({path:`src-tauri/target/workbench-acceptance/analysis-${locale}-${theme}-${width}.png`});
  await page.close();
 }
 console.log("PASS: chapter analysis, explicit model choice with no default, inspector; 8 Chinese/English × light/dark × wide/narrow variants.");
} finally {await browser.close();}
});

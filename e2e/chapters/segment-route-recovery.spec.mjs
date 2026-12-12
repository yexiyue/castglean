import { inspectSegment, chapterTask } from "../chapter-task.mjs";
import assert from 'node:assert/strict';
import { test } from "../managed-browser.mjs";

test("segment-route-recovery", async ({ flowBrowser: browser }) => {
const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(20000);
try {
 await page.goto('http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&windowFixture=1');
 await (await chapterTask(page, '分析本章角色')).click();
 const rows=page.locator('[data-segment-id]'); await inspectSegment(page, rows.nth(1));
 await page.evaluate(()=>{window.fixture.failAnalysisSave=true;});
 await page.getByRole('combobox',{name:'类型',exact:true}).selectOption('thought');
 await page.getByRole('button',{name:'重试保存',exact:true}).waitFor();
 await page.locator('[aria-label="工程首页"]').click();
 await page.waitForURL('http://localhost:1437/');
 await page.waitForFunction(()=>typeof window.fixture.fireWindowClose==='function');
 await page.evaluate(()=>window.fixture.fireWindowClose());
 const close=page.getByRole('alertdialog',{name:'关闭 CastGlean？'});await close.waitFor();
 assert.match(await close.innerText(),/片段修改尚未完成核对/);
 await close.getByRole('button',{name:'继续使用'}).click();
 // 书架不再显示已打开工程切换：从书架回到工程走书籍卡片。
 await page.locator('a[href="/project/fixture-project"]').click();
 await page.getByRole('button',{name:'查看并恢复',exact:true}).click();
 await page.getByRole('button',{name:'重试保存',exact:true}).waitFor();
 assert.equal(await page.getByRole('combobox',{name:'类型',exact:true}).inputValue(),'thought');
 await page.evaluate(()=>{window.fixture.failAnalysisSave=false;});
 await page.getByRole('button',{name:'重试保存',exact:true}).click();
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 const calls=await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==='chapter_analysis_edit').map(c=>c.args));
 assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
 await page.goto('http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&windowFixture=1');
 await (await chapterTask(page, '分析本章角色')).click();
 await inspectSegment(page, page.locator('[data-segment-id]').nth(1));
 await page.evaluate(()=>{window.fixture.delayNextAnalysisEdit=true;});
 await page.getByRole('combobox',{name:'类型',exact:true}).selectOption('thought');
 await page.waitForFunction(()=>typeof window.fixture.releaseAnalysisEdit==='function');
 await page.locator('[aria-label="工程首页"]').click();
 // Deliver the late result only after the editor has left the screen.
 await page.getByRole("main", { name: "书架", exact: true }).waitFor();
 await page.getByRole('combobox',{name:'类型',exact:true}).waitFor({state:'detached'});
 await page.evaluate(()=>window.fixture.releaseAnalysisEdit());
 await page.waitForFunction(()=>window.fixture.calls.filter(c=>c.command==='chapter_analysis_edit').length===1);
 // 书架不再显示已打开工程切换：从书架回到工程走书籍卡片。
 await page.locator('a[href="/project/fixture-project"]').click();
 await page.getByText(/片段修改已保存，待读取/).waitFor();
 await page.getByRole('button',{name:'查看并恢复',exact:true}).click();
 await page.getByRole('button',{name:'重新读取结果',exact:true}).click();
 await page.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
 assert.equal(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==='chapter_analysis_edit').length),1);
 console.log('PASS segment recovery across route and native close warning');
} finally {await browser.close();}
});

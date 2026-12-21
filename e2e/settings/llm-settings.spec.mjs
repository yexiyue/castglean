import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { test } from "../managed-browser.mjs";

test("llm-settings", async ({ flowBrowser: browser }) => {
// Run with tests/helpers/serve-fixtures.mjs; all IPC responses are synthetic.



for (const locale of ['zh','en']) for (const theme of ['light','dark']) for (const width of [1024,720]) {
 const page=await browser.newPage({viewport:{width,height:680}});
 await page.goto(`/settings?fixture=desktop&llmFixture=1&section=models&locale=${locale}&theme=${theme}`);
 await page.locator('[data-slot="settings-layout"]').waitFor();
 const add=page.getByRole('button',{name:locale==='zh'?'添加连接':'Add connection',exact:true}); await add.click();
 const brands = page.getByRole('radiogroup').locator('svg[viewBox]:has(title)');
 await expect(brands).toHaveCount(15);
 await expect.poll(() => brands.evaluateAll((icons) => icons.every((icon) =>
   icon.getAttribute('aria-hidden') === 'true' &&
   icon.querySelector('path') && icon.getBoundingClientRect().width === 16,
 ))).toBe(true);
 await page.getByRole('radio',{name:locale==='zh'?'自定义连接':'Custom connection',exact:true}).click();
 const key = page.getByLabel(locale === 'zh' ? 'API 密钥' : 'API key', { exact: true });
 await expect(key).toBeInViewport();
 const url=page.locator('input[type=url]'); await url.fill('http://localhost:1234/v1');
 await key.fill('test-key');
 await page.getByRole('button',{name:locale==='zh'?'获取模型列表':'Fetch model list',exact:true}).click();
 await page.getByText('Remote model').waitFor();
 const call=await page.evaluate(()=>window.fixture.calls.find(x=>x.command==='llm_list_remote_models'));
 assert.equal(call.args.endpoint,'http://localhost:1234/v1'); assert.equal(call.args.credential,'test-key'); assert.equal(call.args.connectionId,null);
 assert.equal(await page.evaluate(()=>window.fixture.calls.some(x=>x.command==='llm_update_connection')),false);
 assert.equal(await page.getByText('32.8K', {exact:false}).count()>0,true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.close();
}
const page=await browser.newPage({viewport:{width:1024,height:680}});
await page.goto('/settings?fixture=desktop&llmFixture=1&section=models&locale=zh&theme=light');
await page.getByRole("button", { name: /^本地服务/ }).click();
await page.getByRole('button',{name:'编辑连接'}).click();
await page.getByRole('button',{name:'获取模型列表',exact:true}).click();
const catalog = page.getByRole("dialog", { name: "选择模型" });
await catalog.getByText('Remote model').waitFor();
await catalog.getByRole("button", { name: "取消" }).click();
await catalog.waitFor({ state: "hidden" });
await page.getByRole("dialog").getByRole("listitem").filter({hasText:"示例模型"})
  .getByRole("button", { name: "模型参数 示例模型", exact: true }).click();
const effort = page.getByRole('combobox',{name:'思考强度'});
assert.equal(await effort.isDisabled(),false);
await effort.selectOption('high');
assert.equal(await effort.inputValue(),'high');
let call=await page.evaluate(()=>window.fixture.calls.filter(x=>x.command==='llm_list_remote_models').at(-1));
assert.equal(call.args.connectionId,'connection-1');
assert.equal(call.args.credential,null);
await page.getByRole('checkbox',{name:'移除密钥，改用无密钥连接'}).check();
await page.getByRole('button',{name:'获取模型列表',exact:true}).click();
await page.getByText('Remote model').waitFor();
call=await page.evaluate(()=>window.fixture.calls.filter(x=>x.command==='llm_list_remote_models').at(-1));
assert.equal(call.args.credential,'');
await page.close();
await browser.close(); console.log('PASS settings combinations; draft lookup and saved credential choices do not save');
});

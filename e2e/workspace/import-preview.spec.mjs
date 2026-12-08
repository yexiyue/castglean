import assert from 'node:assert/strict';
import { test } from "../managed-browser.mjs";

test("import-preview", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
try {
  await page.goto('http://localhost:1437/?fixture=desktop&empty=1&onboardingCompleted=1');
  await page.evaluate(() => {
    window.fixture.selectedFiles = [
      { id: 'short', filename: 'short.txt', encoding: 'utf-8', bytes: 6, samples: ['一', '二', '三'], samplesOverlap: true },
      { id: 'long', filename: 'long.txt', encoding: 'gbk', bytes: 300, samples: ['相同', '相同', '相同'], samplesOverlap: false },
    ];
  });
  await page.getByRole('button', { name: '导入小说', exact: true }).click();
  await page.waitForURL('**/import**');
  await page.getByRole('button', { name: '选择 TXT 文件', exact: true }).click();
  await page.getByText('short.txt', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'short.txt', exact: true }).click();
  await page.getByRole('button', { name: 'long.txt', exact: true }).click();
  assert.equal(await page.getByText('编码预览（如出现乱码请切换编码，导入后自动分章）').count(), 2);
  assert.equal(await page.getByText('预览片段在原文中有重叠。').count(), 1);
  for (const label of ['开头', '中间', '末尾']) assert.equal(await page.getByText(label, { exact: true }).count(), 2);
  console.log('PASS source samples show position and overlap without treating repeated text as overlap');
} finally { await browser.close(); }
});

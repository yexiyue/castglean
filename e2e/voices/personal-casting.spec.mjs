import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

test("personal casting is opt-in and revocable", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({viewport:{width:1040,height:720}});
  await page.goto("/voices?fixture=desktop&personal=1&officialFixture=1&library=library");
  await page.getByRole("button",{name:"查看音色「山风」"}).click();
  const selector = page.getByRole("combobox",{name:/自动配音/});
  await expect(selector).toContainText("不允许");
  for (const [label] of [["允许 · 女声"],["不允许"]]) {
    await selector.click();
    await page.getByRole("option",{name:label}).click();
    await expect(selector).toContainText(label);
  }
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="set_personal_casting").map(c=>c.args.permission))).toEqual(["Female","Off"].map(mode=>({id:"fixture-voice",fingerprint:"fixture",mode})));
  // 官方音色在音色库中展示官方来源，不展示个人自动配音开关。
  await page.getByRole("button",{name:"查看音色「晚钟」"}).click();
  await expect(page.getByText("官方来源")).toBeVisible();
  await expect(page.getByText("narrator-03")).toBeVisible();
  await expect(page.getByRole("combobox",{name:/自动配音/})).toHaveCount(0);
});

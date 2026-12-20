import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

test("personal casting is opt-in and revocable", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({viewport:{width:1040,height:720}});
  await page.goto("/voices?fixture=desktop&personal=1&library=mine");
  await page.getByRole("button",{name:"查看音色「山风」"}).click();
  const selector = page.getByRole("combobox",{name:/自动配音/});
  await expect(selector).toHaveValue("Off");
  for (const mode of ["Female","Off"]) {
    await selector.selectOption(mode);
    await expect(selector).toHaveValue(mode);
  }
  expect(await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="set_personal_casting").map(c=>c.args.permission))).toEqual(["Female","Off"].map(mode=>({id:"fixture-voice",fingerprint:"fixture",mode})));
});

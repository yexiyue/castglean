const { chromium } = require("../../node_modules/@playwright/test"),
  assert = require("node:assert/strict");
(async () => {
  let b = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    let p = await b.newPage(),
      base = "http://127.0.0.1:4321/taletwill/",
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      if (r.status() >= 400 || !r.url().startsWith(base)) errors.push(r.url());
    });
    for (let w of [1280, 375, 320])
      for (let lang of ["", "en/"])
        for (let page of ["", "guide/", "download/", "license/", "privacy/"]) {
          await p.setViewportSize({ width: w, height: 810 });
          await p.goto(base + lang + page);
          assert.equal(
            await p.evaluate(() => document.documentElement.scrollWidth),
            w,
            lang + page + " overflow " + w,
          );
          if (!page && process.env.SCREENSHOTS)
            await p.screenshot({
              path: process.env.SCREENSHOTS + "/" + (lang ? "en" : "zh") + w + ".png",
            });
        }
    await p.goto(base);
    await p.waitForSelector("astro-island:not([ssr])");
    await p.click(".controls button");
    await p.waitForFunction(() => !document.querySelector("audio").paused);
    await p.click(".modes button:first-child");
    await p.locator(".lines button").nth(1).click();
    await p.waitForFunction(() => document.querySelector("audio").currentSrc.endsWith("/5.mp3"));
    await p.click(".modes button:last-child");
    await p.waitForFunction(() => document.querySelector("audio").currentSrc.endsWith("/1.mp3"));
    await p.waitForFunction(() => document.querySelector("audio").currentSrc.endsWith("/2.mp3"));
    await p.click(".controls button");
    await p.waitForFunction(() => document.querySelector("audio").paused);
    await p.locator(".lines button").last().click();
    await p.waitForFunction(() => document.querySelector("audio").currentSrc.endsWith("/4.mp3"));
    await p.waitForFunction(() => !document.querySelector("audio").getAttribute("src"));
    assert.equal(await p.locator(".lines button").first().getAttribute("aria-current"), "true");
    console.log("30 layouts, play, switch, skip, advance, pause", errors);
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
})();

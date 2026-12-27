const { chromium, webkit, firefox } = require("../../node_modules/@playwright/test");
const assert = require("node:assert/strict");
const release = require("../src/release.json");
const voices = require("../../src-tauri/src/voices/official/catalog.json");

const base = "http://127.0.0.1:4321/taletwill/";
const widths = [1280, 768, 390, 375, 320];
const platforms = ["mac", "win", "linux"].filter((os) => release[os]);
const pages = ["", "guide/", "download/", "license/", "privacy/"];
const features = ["import", "narrator", "cast", "listen", "export"];
const repository = "https://github.com/yexiyue/taletwill";
const decorations =
  ".star-border__light, .specular-button__light, .laser-flow-canvas, .pixel-card-canvas";
const screenshots = process.env.SCREENSHOTS;
const engine = process.env.TEST_BROWSER || "chromium";

async function checkLayout(page) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 810 });
    for (const locale of ["", "en/"]) {
      for (const path of pages) {
        await page.goto(base + locale + path);
        const clipped = await page.evaluate(async () => {
          await document.fonts.ready;
          return [...document.querySelectorAll("header a, main a, main button, h1, footer a")]
            .filter((el) => {
              const box = el.getBoundingClientRect();
              return (
                box.width &&
                (box.left < -1 ||
                  box.right > innerWidth + 1 ||
                  (el.closest("header") && box.height > 48))
              );
            })
            .map((el) => el.innerText);
        });
        assert.deepEqual(clipped, [], locale + path + " clipped links at " + width);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        assert.equal(
          await page.locator(".locale").getAttribute("href"),
          "/taletwill/" + (locale ? "" : "en/") + path,
        );
        assert.equal(await page.locator(".topbar a.github").getAttribute("href"), repository);
        const body = await page.locator("body").innerText();
        assert.doesNotMatch(body, /CastGlean|拾角/i);
        assert.ok((await page.title()).endsWith(locale ? " | TaleTwill" : " | TaleTwill · 织声"));
        if (!locale && !path) assert.match(await page.locator(".intro").innerText(), /^TaleTwill /);
        if (path === "license/") {
          const credit = voices.voices[0].license.attribution;
          assert.ok(body.includes(locale ? `credit ${credit}` : `署名 ${credit}`));
          assert.ok(body.includes(voices.release));
          const link = page.getByRole("link", {
            name: locale ? "Official voice terms" : "官方音色许可",
          });
          assert.match(
            await link.getAttribute("href"),
            /^https:\/\/huggingface\.co\/datasets\/yexiyue\/castglean-voices\/blob\/[a-f0-9]{40}\/LICENSE$/,
          );
        }
        assert.equal(
          await page.locator(".topbar a.download-help").getAttribute("href"),
          "/taletwill/" + locale + "download/",
        );
        if (!path) {
          assert.deepEqual(
            await page.locator(".feature a").evaluateAll((links) => links.map((a) => a.href)),
            features.map((id) => base + locale + "guide/#" + id),
          );
        }
        if (path === "download/") {
          for (const os of platforms) {
            assert.equal(
              await page.locator('.packages [data-platform="' + os + '"]').getAttribute("href"),
              release[os].url,
            );
          }
          assert.equal(await page.getByText("SHA256SUMS").getAttribute("href"), release.checksums);
        }
        if (!path && screenshots) {
          await page.screenshot({
            path: screenshots + "/" + (locale ? "en" : "zh") + width + ".png",
          });
        }
      }
    }
  }
}

// Check for drawn pixels, not just a mounted canvas.
function waitForPixels(page, selector) {
  return page.waitForFunction((query) => {
    const canvas = document.querySelector(query);
    if (!canvas?.width) return false;
    return canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height)
      .data.some(Boolean);
  }, selector);
}

// Firefox can reach a lazy image before it has started the request.
function waitForImage(page, selector) {
  return page.waitForFunction((query) => {
    const image = document.querySelector(query);
    return image?.complete && image.naturalWidth > 0;
  }, selector);
}

async function checkHighlight(page, selector, interact) {
  const canvas = page.locator(selector + " .specular-button__light");
  await canvas.waitFor();
  const before = await canvas.evaluate((el) => window.drawCounts.get(el) || 0);
  await interact();
  await page.waitForFunction(
    ({ selector, before }) =>
      window.drawCounts.get(document.querySelector(selector + " .specular-button__light")) > before,
    { selector, before },
  );
}

async function checkMotion(page) {
  // Count the actual draws, including work caused by pointer events.
  await page.addInitScript(() => {
    window.drawCounts = new WeakMap();
    const prototype = WebGL2RenderingContext.prototype;
    const draw = prototype.drawArrays;
    prototype.drawArrays = function (...args) {
      window.drawCounts.set(this.canvas, (window.drawCounts.get(this.canvas) || 0) + 1);
      return draw.apply(this, args);
    };
  });
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        ),
    );
  const frames = () => canvas.evaluate((el) => window.drawCounts.get(el) || 0);
  const running = async () =>
    page.waitForFunction(
      (n) => window.drawCounts.get(document.querySelector(".particle-rays")) > n,
      await frames(),
    );
  const toggle = page.locator(".motion-toggle");
  const canvas = page.locator(".particle-rays");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base);
  await toggle.waitFor();
  await running();
  await waitForPixels(page, ".topbar .github .star-border__light");
  await checkHighlight(page, ".hero .download-control", () =>
    page.locator(".hero .download-link").hover(),
  );
  await toggle.press("Space");
  assert.equal(await toggle.getAttribute("aria-label"), "继续动画");
  await settle();
  const paused = await frames();
  assert.equal(await page.locator(decorations).count(), 0);
  await page.mouse.move(700, 145);
  await settle();
  assert.equal(await frames(), paused);
  await toggle.press("Enter");
  await running();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await canvas.waitFor({ state: "detached" });
  assert.ok(await toggle.isHidden());
  assert.equal(await page.locator(decorations).count(), 0);
  assert.ok(await page.locator(".hero-mark .mark").isVisible());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await toggle.waitFor();
  await running();
  await page.locator('.hero a[href="#listen"]').click();
  await page.waitForFunction(
    () => document.querySelector(".hero").getBoundingClientRect().bottom < 1,
  );
  await settle();
  const offscreen = await frames();
  await settle();
  assert.equal(await frames(), offscreen);
  await waitForImage(page, "#listen .cover");
  assert.ok(await page.locator("#listen > audio").evaluate((el) => el.paused && !el.currentSrc));
}

async function checkInteractions(page) {
  const studio = page.locator("#studio figure");
  await studio.locator("img").hover();
  await waitForImage(page, "#studio img");
  assert.equal(await studio.locator("button, canvas:not(.laser-flow-canvas)").count(), 0);
  await page.waitForFunction(
    () => window.drawCounts.get(document.querySelector(".laser-flow-canvas")) > 1,
  );
  assert.equal(
    await studio.locator(".studio-light").evaluate((el) => getComputedStyle(el).pointerEvents),
    "none",
  );
  await studio.getByRole("link").press("Enter");
  await page.waitForURL(base + "studio.png");
  await page.goto(base + "#features");
  await page.locator(".feature .pixel-card-canvas").first().waitFor();
  const cards = page.locator(".feature a");
  await cards.first().hover();
  await waitForPixels(page, ".feature[data-active] .pixel-card-canvas");
  await cards.nth(2).focus();
  await waitForPixels(page, ".feature:focus-within .pixel-card-canvas");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction((selector) => !document.querySelector(selector), decorations);
  await cards.nth(2).press("Enter");
  await page.waitForURL(base + "guide/#cast");
  assert.ok(await page.locator(".guide #cast:target").isVisible());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(base);

  const chooser = page.locator(".hero button[popovertarget]");
  await chooser.click();
  await page.locator(".hero .download-help").click();
  await page.waitForURL(base + "download/");
  await checkHighlight(page, '.package .download-control:has([data-platform="mac"])', () =>
    page.locator('.package [data-platform="mac"]').hover(),
  );
  await page.waitForFunction(
    () => Number(document.querySelector(".package .spotlight-card__light").style.opacity) > 0,
  );
  await page.locator('.package [data-platform="mac"]').focus();
  // WebKit on macOS uses Option+Tab to include links in keyboard navigation.
  await checkHighlight(page, '.package .download-control:has([data-platform="win"])', () =>
    page.keyboard.press(engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab"),
  );
  assert.ok(await page.locator('[data-platform="win"]:focus-visible').isVisible());

  await page.locator(".nav-guide").click();
  await page.waitForURL(base + "guide/");
  await page.locator('.line-sidebar a[href="#cast"]').press("Enter");
  await page.waitForURL(base + "guide/#cast");
  await page.waitForSelector('.line-sidebar a[aria-current="location"][href="#cast"]');
  assert.ok(await page.locator(".guide #cast:target").isVisible());
}

// Supply platform hints explicitly rather than relying on the machine running Playwright.
async function checkDownloads(browser) {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const scenarios = [
    { platform: "macOS", architecture: "arm", bitness: "64", expected: "mac" },
    { platform: "Windows", architecture: "x86", bitness: "64", expected: "win", locale: "en/" },
    { ua: "Windows NT 10.0; Win64; x64", expected: "win" },
    { platform: "macOS", architecture: "x86", bitness: "64" },
    { platform: "Windows", architecture: "arm", bitness: "64", ua: "Windows NT 10.0; Win64; x64" },
    { platform: "macOS", denied: true },
    { ua: "Macintosh; Intel Mac OS X 10_15_7" },
    { ua: "Macintosh; Intel Mac OS X 10_15_7", touch: 5 },
    { platform: "Linux", ua: "Linux x86_64" },
    {
      platform: "Linux",
      architecture: "x86",
      bitness: "64",
      expected: release.linux ? "linux" : undefined,
    },
    { ua: "X11; Linux x86_64", expected: release.linux ? "linux" : undefined },
    { ua: "X11; Linux aarch64" },
    { ua: "Linux x86_64; Android" },
    { platform: "Windows", architecture: "x86", bitness: "32" },
  ];
  await page.addInitScript((devices) => {
    const data = devices[Number(location.search.slice(1))];
    const hints = data.platform && {
      ...data,
      getHighEntropyValues: async () => {
        if (data.denied) throw Error("No client hints");
        return data;
      },
    };
    Object.defineProperties(navigator, {
      userAgentData: { value: hints },
      userAgent: { value: data.ua || data.platform },
      maxTouchPoints: { value: data.touch || 0 },
    });
    // Exercise the actual links without transferring desktop installers.
    document.addEventListener(
      "click",
      (event) => {
        const installer = event.target.closest("a[data-platform]");
        if (installer) {
          event.preventDefault();
          window.selected = installer.href;
        }
      },
      true,
    );
  }, scenarios);
  try {
    for (const [i, { expected, locale = "" }] of scenarios.entries()) {
      await page.goto(base + locale + "?" + i);
      const hero = page.locator(".hero");
      const toggle = hero.locator("button[popovertarget]");
      await toggle.waitFor();
      const direct = hero.locator(".download-control a");
      assert.equal(await direct.count(), expected ? 1 : 0);
      if (expected) {
        assert.equal(await direct.getAttribute("href"), release[expected].url);
        await direct.click();
        assert.equal(await page.evaluate(() => window.selected), release[expected].url);
      }
      const menu = hero.locator(".download-options");
      await toggle.press("ArrowDown");
      await menu.waitFor();
      assert.equal(
        (await menu.locator(".download-version").innerText()).replace(/\s+/g, " "),
        "TaleTwill " + release.tag,
      );
      assert.equal(await menu.locator(".recommendation").count(), expected ? 1 : 0);
      const choices = menu.locator(".installer");
      assert.equal(await choices.count(), platforms.length);
      if (expected) {
        assert.equal(await choices.first().getAttribute("href"), release[expected].url);
        assert.ok(await choices.first().locator(".recommendation").isVisible());
      }
      for (const os of platforms) {
        const link = menu.locator('[data-platform="' + os + '"]');
        assert.equal(await link.getAttribute("href"), release[os].url);
        assert.ok((await link.innerText()).includes(release[os].mb + " MiB"));
      }
      assert.ok(await choices.first().evaluate((el) => el === document.activeElement));
      await page.keyboard.press("ArrowDown");
      assert.ok(await choices.nth(1).evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      assert.ok(await toggle.evaluate((el) => el === document.activeElement));
      if (!expected) continue;
      await toggle.click();
      await choices.nth(1).click();
      await menu.waitFor({ state: "hidden" });
      assert.equal(
        await page.evaluate(() => window.selected),
        release[expected === "mac" ? "win" : "mac"].url,
      );
      await page.locator(".topbar button[popovertarget]").click();
      await page.locator("h1").click();
      assert.ok(await page.locator(".topbar .download-options").isHidden());
      await page.goto(base + locale + "download/?" + i);
      await page.locator('.package [data-recommended][data-platform="' + expected + '"]').waitFor();
      assert.equal(await page.locator(".package .recommendation:visible").count(), 1);
    }
  } finally {
    await page.close();
  }
}

async function checkTouch(browser) {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, platform: "Android" },
    }),
  );
  await page.goto(base + "#studio");
  await page.locator("#studio img").tap();
  await page.waitForURL(base + "studio.png");
  await page.goto(base + "en/#features");
  await page.locator(".feature a").last().tap();
  await page.waitForURL(base + "en/guide/#export");
  await page.goto(base + "en/");
  await page.locator(".listening-desk").scrollIntoViewIfNeeded();
  await waitForImage(page, ".listening-desk");
  await page.locator(".get-app button.download-choose").tap();
  await page.locator(".get-app .download-help").tap();
  await page.waitForURL(base + "en/download/");
  await page.goto(base);
  await page.locator(".nav-guide").tap();
  await page.locator('.line-sidebar a[href="#export"]').tap();
  await page.waitForURL(base + "guide/#export");
  // The anchor changes before the smooth scroll finishes. Return to the header
  // after reaching the section, so it won't scroll away mid-interaction.
  await page.waitForFunction(
    () => document.querySelector(".guide #export").getBoundingClientRect().top < innerHeight,
  );
  await page
    .locator(".topbar")
    .evaluate((header) => header.scrollIntoView({ behavior: "instant" }));
  await page.locator(".topbar button[popovertarget]").tap();
  await page.locator(".topbar .download-help").tap();
  await page.waitForURL(base + "download/");
  assert.equal(await page.locator(".packages [data-platform]").count(), platforms.length);
  await page.close();
}

async function checkWithoutPopover(browser) {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    delete HTMLElement.prototype.showPopover;
  });
  await page.goto(base);
  await page.waitForSelector(".hero astro-island:not([ssr]) .download-link");
  assert.equal(await page.locator(".hero button[popovertarget]").count(), 0);
  await page.locator(".hero .download-link").click();
  await page.waitForURL(base + "download/");
  assert.equal(await page.locator(".packages [data-platform]").count(), platforms.length);
  await page.close();
}

async function checkFallback(page) {
  await page.goto(base + "en/");
  const toggle = page.getByRole("button", { name: "Pause animation" });
  await toggle.waitFor();
  await page.locator(".particle-rays").evaluate((canvas) => {
    canvas.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext();
  });
  await toggle.waitFor({ state: "hidden" });
  assert.ok(await page.locator(".particle-rays").isHidden());
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (name, ...args) {
      return name === "webgl2" ? null : original.call(this, name, ...args);
    };
  });
  await page.reload();
  await page.locator(".particle-rays").waitFor({ state: "attached" });
  assert.ok(await toggle.isHidden());
  assert.match(
    await page.locator(".rays-frame").evaluate((el) => getComputedStyle(el).backgroundImage),
    /underwater.*webp/,
  );
  assert.ok(await page.locator(".hero .download-link").isVisible());
  await page.locator(".controls button").click();
  await page.waitForFunction(() => document.querySelector("#listen > audio").currentTime > 0);
  await page.locator(".controls button").click();
}

async function checkPlayer(page) {
  const play = page.locator(".controls button");
  const solo = page.locator(".modes button").first();
  const cast = page.locator(".modes button").last();
  const rows = page.locator(".lines button");
  const sound = page.locator("#listen > audio");
  const waitForClip = (n) =>
    page.waitForFunction((clip) => {
      const audio = document.querySelector("#listen > audio");
      return (
        !audio.paused &&
        !audio.error &&
        audio.currentTime > 0 &&
        audio.currentSrc.endsWith("/" + clip + ".mp3")
      );
    }, n);
  await play.press("Enter");
  await waitForClip(0);
  await page.waitForFunction(
    () => Number(document.querySelector(".meter").style.getPropertyValue("--played")) > 0,
  );
  await play.press("Space");
  assert.ok(await sound.evaluate((el) => el.paused));
  await solo.click();
  assert.ok(await sound.evaluate((el) => el.paused && !el.getAttribute("src")));
  await rows.nth(1).press("Enter");
  await waitForClip(5);
  assert.equal(await rows.nth(1).locator(".speaker").innerText(), "旁白");
  await cast.click();
  await waitForClip(1);
  assert.equal(await rows.nth(1).locator(".speaker").innerText(), "阿林");
  await waitForClip(2);
  assert.equal(await rows.nth(2).getAttribute("aria-current"), "true");
  await play.click();
  await rows.last().click();
  await waitForClip(4);
  await page.waitForFunction(() => !document.querySelector("#listen > audio").getAttribute("src"));
  assert.equal(await rows.first().getAttribute("aria-current"), "true");

  await page.route("**/demo/3.mp3", (route) => route.abort(), { times: 1 });
  await rows.nth(3).click();
  await page.getByRole("alert").waitFor();
  assert.ok(await sound.evaluate((el) => el.paused));
  await page.getByRole("button", { name: "重试" }).click();
  await waitForClip(3);
  await page.getByRole("alert").waitFor({ state: "hidden" });
  await play.click();
}

async function checkStatic(browser) {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.5,
  });
  await page.goto(base);
  assert.ok(await page.locator("audio[controls]").isVisible());
  assert.ok(await page.locator(".motion-toggle").isHidden());
  assert.equal(await page.locator("button[popovertarget]").count(), 0);
  assert.ok(await page.locator('a[href="/taletwill/studio.png"]').isVisible());
  assert.equal(await page.locator(".topbar a.github").getAttribute("href"), repository);
  assert.equal(await page.locator(".feature a").count(), features.length);
  assert.equal(await page.locator(decorations).count(), 0);
  if (screenshots) {
    // The title sits slightly inside the lower edge of the art on wide screens.
    await page.locator(".hero-mark").screenshot({
      path: screenshots + "/readme-weave.png",
      style: ".hero-copy { visibility: hidden; }",
    });
  }
  await page.locator(".hero .download-link").click();
  await page.waitForURL(base + "download/");
  assert.equal(await page.locator('[data-platform="win"]').getAttribute("href"), release.win.url);
  await page.locator(".nav-guide").click();
  await page.locator('.line-sidebar a[href="#narrator"]').click();
  await page.waitForURL(base + "guide/#narrator");
  await page.close();
}

(async () => {
  const browser = await { chromium, webkit, firefox }[engine].launch({
    executablePath: process.env.BROWSER_EXECUTABLE,
  });
  try {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400 || !r.url().startsWith(base)) errors.push(r.url());
    });
    await checkLayout(page);
    await checkMotion(page);
    await checkPlayer(page);
    await checkInteractions(page);
    await checkDownloads(browser);
    await checkWithoutPopover(browser);
    await checkTouch(browser);
    await checkFallback(page);
    await checkStatic(browser);
    assert.deepEqual(errors, []);
    console.log(
      engine,
      widths.length * pages.length * 2,
      "layouts, GitHub Star, device selection, download menus, motion, studio light and image, feature cards, guide, touch, WebGL fallbacks, audio, retry and JS-free fallback passed",
    );
  } finally {
    await browser.close();
  }
})();

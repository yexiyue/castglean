const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("../../node_modules/@playwright/test");
const { gunzipSync } = require("node:zlib");
const path = require("node:path");

const origin = "http://127.0.0.1:46121";
const site = origin + "/taletwill/";
const dist = process.env.SITE_DIST || path.resolve(__dirname, "../dist");

async function verify(browser) {
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const events = [];
  const unexpected = [];
  const page = await context.newPage();
  const panel = page.locator("#analytics-choice");
  const notice = page.locator(".notice");
  const choice = "taletwill.site.analytics";
  const session = "taletwill.site.session";
  let loads = 0;
  let failClips = false;
  context.setDefaultTimeout(6500);
  context.on("weberror", (error) => unexpected.push(error.error().message));
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    // WebKit reads the intercepted beacon's Blob through an in-memory URL.
    if (url.protocol === "blob:" && url.origin === origin) return route.continue();
    if (!url.href.startsWith(site)) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (/\/module\..*js$/.test(url.pathname)) loads++;
    if (failClips && url.pathname.endsWith(".mp3")) {
      return route.fulfill({ status: 503, body: "" });
    }
    const relative = url.pathname.slice("/taletwill/".length);
    return route.fulfill({
      path: path.join(dist, relative, relative.endsWith("/") || !relative ? "index.html" : ""),
    });
  });
  await context.exposeFunction("collect", (url, bytes) => {
    assert.equal(new URL(url).origin, origin);
    let body = Buffer.from(bytes);
    if (body[0] === 31 && body[1] === 139) body = gunzipSync(body);
    let text = body.toString();
    if (text.startsWith("data="))
      text = Buffer.from(new URLSearchParams(text).get("data"), "base64").toString();
    const payload = JSON.parse(text);
    assert.doesNotMatch(text, /redacted-query|redacted-source|\$initial_|\$referrer/);
    events.push(...(payload.batch ?? [payload]));
  });
  await context.addInitScript(() => {
    // Model a regular browser only in this isolated, offline PostHog fixture.
    Object.defineProperty(navigator, "webdriver", { value: false });
    Object.defineProperty(navigator, "userAgentData", {
      value: {
        platform: "Windows",
        mobile: false,
        getHighEntropyValues: async () => ({ architecture: "x86", bitness: "64" }),
      },
    });
    navigator.sendBeacon = (url, data) => {
      new Response(data)
        .arrayBuffer()
        .then((bytes) => window.collect(url, Array.from(new Uint8Array(bytes))));
      return true;
    };
    document.addEventListener(
      "click",
      (event) => {
        if (event.target.closest("a[data-platform], a.github")) event.preventDefault();
      },
      true,
    );
  });
  const count = (name) => events.filter((row) => row.event === "website_" + name).length;
  const waitFor = async (name, total) => {
    for (let i = 0; i < 60 && count(name) < total; i++) await page.waitForTimeout(75);
    assert.equal(count(name), total, name + " " + JSON.stringify(unexpected));
  };
  for (const [width, height] of [
    [1280, 800],
    [768, 650],
    [375, 667],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    for (const locale of ["", "en/"]) {
      await page.goto(site + locale);
      await notice.waitFor();
      await page.locator(".hero .download-toggle").waitFor();
      await page.evaluate(() => document.fonts.ready);
      const box = await notice.locator("div").first().boundingBox();
      assert.ok(box.x >= 0 && box.y + box.height <= height);
      if (width >= 768) assert.equal(Math.round(box.x + box.width), width - 20);
      const [no, yes] = await notice.locator("button").all();
      assert.equal((await no.boundingBox()).width, (await yes.boundingBox()).width);
      assert.ok(
        await page
          .locator(".hero .actions a:not(.installer,.download-help),.hero .download-toggle")
          .evaluateAll((controls) =>
            controls.every((control) => {
              const box = control.getBoundingClientRect();
              return control.contains(
                document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
              );
            }),
          ),
        `Covered action on ${locale} ${width}px`,
      );
      assert.equal(
        await notice.locator("a").getAttribute("href"),
        "/taletwill/" + locale + "privacy/#analytics",
      );
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator(".hero .download-link[data-platform=win]").click();
  // Use a different resource so Firefox cannot satisfy the later failure case from its media cache.
  await page.locator(".lines button").last().click();
  await page.waitForFunction(() => document.querySelector("#listen > audio").currentTime > 0);
  await page.locator(".controls button").click();
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), choice), null);
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), session), null);
  await notice.getByRole("button", { name: "Decline" }).click();
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), choice), "no");
  await page.goto(site);
  assert.ok(await notice.isHidden());
  await page.goto(site + "privacy/#analytics");
  assert.equal(await notice.count(), 0);
  await panel.locator('[value="no"][aria-pressed="true"]').waitFor();
  assert.deepEqual([loads, events.length], [0, 0]);
  await page.evaluate((key) => localStorage.removeItem(key), choice);
  await page.goto(site + "?private=redacted-query", {
    referer: origin + "/redacted-source",
  });
  await notice.waitFor();
  assert.deepEqual([loads, events.length], [0, 0]);
  await notice.getByRole("button", { name: "允许" }).press("Enter");
  await waitFor("page_viewed", 1);
  assert.equal(events.length, 1);
  assert.ok(await notice.isHidden());
  assert.equal((await context.cookies()).length, 0);
  await page.goto(site + "en/");
  await waitFor("page_viewed", 2);
  const controls = page.locator(".controls button");
  const clip = page.locator("#listen > audio");
  await page.locator('[data-listen="header"]').click();
  await page.locator('[data-listen="hero"]').click();
  await waitFor("demo_link_clicked", 2);
  assert.equal(count("demo_play_requested"), 0);
  assert.deepEqual(
    events.filter((e) => e.event === "website_demo_link_clicked").map((e) => e.properties.entry),
    ["header", "hero"],
  );
  failClips = true;
  await controls.click();
  await waitFor("demo_failed", 1);
  assert.equal(count("demo_started"), 0);
  failClips = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await waitFor("demo_started", 1);
  await controls.click();
  await page.getByRole("button", { name: "Play excerpt" }).click();
  await page.locator(".modes button").first().click();
  await waitFor("demo_mode_changed", 1);
  await page.locator(".lines button").last().click();
  await page.waitForFunction(() => !document.querySelector("#listen > audio").hasAttribute("src"));
  assert.deepEqual([count("demo_started"), count("demo_completed")], [1, 0]);
  await clip.evaluate((audio) => {
    audio.defaultPlaybackRate = 4;
    audio.playbackRate = 4;
  });
  await controls.click();
  await waitFor("demo_started", 2);
  await waitFor("demo_completed", 1);
  assert.equal(count("demo_started"), 2);
  assert.deepEqual(
    events.filter((e) => e.event === "website_demo_play_requested").map((e) => e.properties.entry),
    ["play", "retry", "play", "line", "play"],
  );
  await page.locator(".hero .download-toggle").click();
  await waitFor("download_menu_opened", 1);
  assert.equal(count("download_clicked"), 0);
  await page.locator(".hero .installer[data-platform=mac]").click();
  await page.locator(".hero .download-link[data-platform=win]").click();
  await page.locator(".topbar a.github").click();
  await waitFor("github_clicked", 1);
  await waitFor("download_clicked", 2);
  await page.goto(site + "download/");
  await waitFor("page_viewed", 3);
  await page.locator(".packages [data-platform=win][data-recommended]").click();
  await waitFor("download_clicked", 3);
  assert.deepEqual(
    events
      .filter((row) => row.event === "website_download_clicked")
      .map(({ properties: p }) => [
        p.page,
        p.locale,
        p.entry,
        p.selection,
        p.platform,
        p.recommended,
      ]),
    [
      ["home", "en", "hero", "menu", "mac", "win"],
      ["home", "en", "hero", "direct", "win", "win"],
      ["download", "zh-CN", "download", "page", "win", "win"],
    ],
  );
  await page.goto(site + "en/privacy/");
  await waitFor("page_viewed", 4);
  assert.ok(events[0].properties.distinct_id);
  assert.ok(
    events.every(
      ({ properties: p }) =>
        p.distinct_id === events[0].properties.distinct_id &&
        p.surface === "website" &&
        p.release_version &&
        p.$process_person_profile === false,
    ),
  );
  const other = await context.newPage();
  await other.goto(site);
  await waitFor("page_viewed", 5);
  assert.notEqual(events.at(-1).properties.distinct_id, events[0].properties.distinct_id);
  const before = events.length;
  await panel.locator('[value="yes"][aria-pressed="true"]').waitFor();
  await panel.getByRole("button", { name: "Decline" }).click();
  await other.waitForFunction((key) => sessionStorage.getItem(key) === null, session);
  await other.locator(".topbar a.github").click();
  await other.close();
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), session), null);
  const previous = loads;
  await page.goto(site);
  await page.locator(".hero .download-toggle").click();
  await page.locator(".hero .installer[data-platform=win]").click();
  await page.waitForTimeout(200);
  assert.deepEqual([loads, events.length], [previous, before]);
  await page.goto(site + "privacy/");
  await panel.getByRole("button", { name: "允许" }).click();
  await waitFor("page_viewed", 6);
  assert.notEqual(events.at(-1).properties.distinct_id, events[0].properties.distinct_id);
  const resumed = [loads, events.length];
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("Blocked storage");
      },
    });
  });
  await page.goto(site);
  await page.locator(".hero .download-toggle").click();
  assert.ok(await notice.isHidden());
  await page.goto(site + "privacy/");
  await page.locator("#analytics-unavailable").waitFor();
  assert.deepEqual([loads, events.length], resumed);
  assert.deepEqual(unexpected, []);
  console.log(
    "Verified bilingual non-blocking consent, opt-out, session continuity, player requests, errors, retries, completion, downloads, GitHub, redaction, cross-tab withdrawal and blocked storage without external requests.",
  );
}

(async () => {
  const engine = process.env.TEST_BROWSER || "chromium";
  const browser = await { chromium, firefox, webkit }[engine].launch();
  try {
    await verify(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

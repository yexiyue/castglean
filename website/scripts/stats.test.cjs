const assert = require("node:assert/strict");
const { chromium } = require("../../node_modules/@playwright/test");
const { gunzipSync } = require("node:zlib");
const path = require("node:path");

const origin = "http://127.0.0.1:46121";
const site = origin + "/taletwill/";
const dist = process.env.SITE_DIST || path.resolve(__dirname, "../dist");

async function verify(browser) {
  const page = await browser.newPage({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const events = [];
  const unexpected = [];
  let loads = 0;
  page.setDefaultTimeout(6500);
  page.on("pageerror", (error) => unexpected.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!url.href.startsWith(site)) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (/\/module\..*js$/.test(url.pathname)) loads++;
    const relative = url.pathname.slice("/taletwill/".length);
    return route.fulfill({
      path: path.join(dist, relative, relative.endsWith("/") || !relative ? "index.html" : ""),
    });
  });
  await page.exposeFunction("collect", (url, bytes) => {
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
  await page.addInitScript(() => {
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
  await page.goto(site + "privacy/?private=redacted-query", {
    referer: origin + "/redacted-source",
  });
  await page.getByText("开启统计").waitFor();
  assert.deepEqual([loads, events.length], [0, 0]);
  await page.locator("#consent").click();
  await waitFor("page_viewed", 1);
  await page.goto(site + "en/");
  await waitFor("page_viewed", 2);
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
  const before = events.length;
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
  await page.getByText("Disable analytics").click();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("taletwill.site.session")), null);
  const previous = loads;
  await page.goto(site);
  await page.locator(".hero .download-toggle").click();
  await page.locator(".hero .installer[data-platform=win]").click();
  await page.waitForTimeout(200);
  assert.deepEqual([loads, events.length], [previous, before]);
  assert.deepEqual(unexpected, []);
  console.log(
    "Verified consent, session continuity, menu/direct/page selection, GitHub click, URL removal and withdrawal without external requests.",
  );
}

(async () => {
  const browser = await chromium.launch();
  try {
    await verify(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

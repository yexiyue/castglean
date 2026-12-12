import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "../managed-browser.mjs";

test("theme-contrast", async ({ flowBrowser: browser }) => {
const css = await readFile(new URL("../../src/index.css", import.meta.url), "utf8");
// Speaker tints are shared by both themes, with mix amounts defined at the point of use.
const speakerTokens = ["blue", "rose", "teal", "purple", "amber", "cyan", "green", "magenta"].map((name) => "speaker-" + name);
const declarations = (selector) => new Set([...css.match(selector)[1].matchAll(/--([\w-]+)\s*:/g)].map((match) => match[1]).filter((name) => ![...speakerTokens, "app-header-height", "scrollbar-size", "scrollbar-thumb", "radius", "corner-control", "corner-item", "corner-surface", "corner-overlay"].includes(name)));
assert.deepEqual(declarations(/:root\s*\{([^}]+)\}/), declarations(/\.dark\s*\{([^}]+)\}/));



try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage();
    await page.goto(`http://localhost:1437/__geometry?theme=${theme}`);
    const speakers = await page.evaluate((names) => {
      const root = getComputedStyle(document.documentElement);
      return names.map((name) => {
        const value = root.getPropertyValue("--" + name).trim();
        return CSS.supports("color", value) ? value : null;
      });
    }, speakerTokens);
    assert.ok(speakers.every(Boolean), theme);
    assert.equal(new Set(speakers).size, speakerTokens.length);
    const results = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      const color = (value) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = value.trim();
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].map((n) => n / 255);
      };
      const over = (fg, bg) => fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
      const luminance = (rgb) => rgb.slice(0, 3).reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), 0);
      const ratio = (a, b) => {
        const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
        return (high + 0.05) / (low + 0.05);
      };
      const token = (name) => color(root.getPropertyValue(`--${name}`));
      const pairs = [
        ["foreground", "background", 4.5], ["foreground", "card", 4.5],
        ["muted-foreground", "card", 4.5], ["primary-foreground", "primary", 4.5],
        ["accent-foreground", "accent", 4.5], ["popover-foreground", "popover", 4.5],
      ];
      return pairs.map(([fg, bg, minimum]) => ({ name: `${fg}/${bg}`, value: ratio(token(fg), token(bg)), minimum }));
    });
    for (const result of results) assert.ok(result.value >= result.minimum, `${theme} ${result.name}: ${result.value.toFixed(2)} < ${result.minimum}`);
    const input = page.getByRole("textbox", { name: "Input", exact: true });
    await input.focus();
    await page.waitForTimeout(250);
    const focused = await input.evaluate((element) => getComputedStyle(element).boxShadow);
    const ringColor = focused.match(/(oklab\([^)]*\)|rgba?\([^)]*\)) 0px 0px 0px 3px/)?.[1];
    assert.ok(ringColor, `${theme}: focus ring absent`);
    const button = page.getByRole("button", { name: "default", exact: true });
    await button.hover();
    await page.waitForTimeout(250);
    const rendered = await button.evaluate((element, ring) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      const color = (value) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].map((n) => n / 255); };
      const blend = (fg, bg) => fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
      const lum = (rgb) => rgb.slice(0, 3).reduce((s, v, i) => s + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), 0);
      const contrast = (a, b) => { const [lo, hi] = [lum(a), lum(b)].sort((x, y) => x - y); return (hi + 0.05) / (lo + 0.05); };
      const surface = color(getComputedStyle(document.documentElement).getPropertyValue("--background").trim());
      const style = getComputedStyle(element);
      return { hover: contrast(color(style.color), blend(color(style.backgroundColor), surface)), focus: contrast(blend(color(ring), surface), surface) };
    }, ringColor);
    assert.ok(rendered.hover >= 4.5, `${theme} hover text: ${rendered.hover.toFixed(2)}`);
    const slider = page.getByRole("slider", { name: "Test progress" });
    assert.equal(await page.getByRole("button", { name: "sm", exact: true }).evaluate((element) => getComputedStyle(element).fontSize), "12.8px");
    const secondary = page.getByRole("button", { name: "Secondary" });
    const beforeHover = await secondary.evaluate((element) => getComputedStyle(element).backgroundColor);
    await secondary.hover();
    await page.waitForTimeout(200);
    const afterHover = await secondary.evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.notEqual(afterHover, beforeHover, `${theme} secondary hover color`);
    assert.equal(await slider.getAttribute("aria-valuenow"), "25");
    assert.equal(await slider.getAttribute("aria-valuetext"), "25%");
    assert.equal(await slider.getAttribute("min"), "0");
    assert.equal(await slider.getAttribute("max"), "100");
    assert.equal(await slider.getAttribute("step"), "1");
    await slider.focus();
    await page.waitForTimeout(250);
    assert.match(await slider.evaluate((element) => getComputedStyle(element.parentElement).boxShadow), /0px 0px 0px 3px/);
    await slider.press("ArrowRight");
    assert.equal(await slider.getAttribute("aria-valuenow"), "26");
    assert.equal(await slider.getAttribute("aria-valuetext"), "26%");
    console.log(`PASS ${theme}: ${results.map((r) => `${r.name} ${r.value.toFixed(2)}`).join(", ")}; hover ${rendered.hover.toFixed(2)}, focus ${rendered.focus.toFixed(2)}`);
    await page.close();
  }
} finally {
  await browser.close();
}
});

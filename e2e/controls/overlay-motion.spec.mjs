import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

async function trackAnimations(page) {
  await page.addInitScript(() => {
    window.fixtureAnimatedSlots = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const slot = this.getAttribute("data-slot");
      if (slot) window.fixtureAnimatedSlots.push(slot);
      return animate.apply(this, args);
    };
  });
}

async function expectVisibleImmediately(element) {
  await element.waitFor({ state: "visible" });
  const styles = await element.evaluate(el => {
    const css = getComputedStyle(el);
    return {
      slot: el.dataset.slot,
      animation: css.animationName,
      transition: css.transitionDuration,
      opacity: css.opacity,
      active: el.getAnimations().length,
      animated: window.fixtureAnimatedSlots.includes(el.dataset.slot),
    };
  });
  assert.equal(styles.animation, "none", styles.slot);
  assert.equal(styles.transition, "0s", styles.slot);
  assert.equal(styles.active, 0, styles.slot);
  assert.equal(styles.animated, false, styles.slot);
  assert.equal(styles.opacity, "1", styles.slot);
}

test("overlay-motion", async ({ flowBrowser: browser }) => {
try {
  for (const motion of ["reduce", "no-preference"]) {
    const page = await browser.newPage({ reducedMotion: motion, viewport: { width: 1024, height: 680 } });
    await trackAnimations(page);
    await page.goto("http://localhost:1437/__geometry");
    for (const [button, slot, overlay] of [["Dialog", "dialog-content", "dialog-overlay"], ["Alert", "alert-dialog-content", "alert-dialog-overlay"], ["Sheet", "sheet-content", "sheet-overlay"], ["Popover", "popover-content", null], ["Menu", "dropdown-menu-content", null]]) {
      const trigger = page.getByRole("button", { name: button, exact: true });
      await trigger.click();
      const content = page.locator(`[data-slot="${slot}"]`);
      await content.waitFor({ state: "visible" });
      if (slot === "dialog-content") {
        assert.equal(await content.evaluate(el => getComputedStyle(el).padding), "0px");
        assert.equal(await content.locator('[data-slot="dialog-body"]').evaluate(el => getComputedStyle(el).padding), "16px 20px");
      }
      await expectVisibleImmediately(content);
      if (overlay) await expectVisibleImmediately(page.locator(`[data-slot="${overlay}"]`));
      if (slot === "dropdown-menu-content") {
        const submenu = page.getByRole("menuitem", { name: "Submenu" });
        await submenu.focus(); await submenu.press("ArrowRight");
        const subContent = page.locator('[data-slot="dropdown-menu-sub-content"]');
        await expectVisibleImmediately(subContent);
        await page.keyboard.press("Escape");
        await subContent.waitFor({ state: "hidden" });
      }
      const surfaces = [content];
      if (overlay) surfaces.push(page.locator(`[data-slot="${overlay}"]`));
      await closeWithoutFrames(page, ...surfaces);
      await content.waitFor({ state: "hidden" });
      await page.waitForFunction(el => el === document.activeElement, await trigger.elementHandle());
    }
    const select = page.getByRole("combobox", { name: "Select", exact: true });
    await select.click();
    const content = page.locator('[data-slot="select-content"]');
    await expectVisibleImmediately(content);
    await closeWithoutFrames(page, content);
    await content.waitFor({ state: "hidden" });
    await page.waitForFunction(el => el === document.activeElement, await select.elementHandle());
    await page.getByRole("button", { name: "Tooltip" }).hover();
    const tooltip = page.locator('[data-slot="tooltip-content"]');
    await expectVisibleImmediately(tooltip);
    await page.mouse.move(0, 0);
    const comboPage = await browser.newPage({ reducedMotion: motion });
    await trackAnimations(comboPage);
    await comboPage.goto("http://localhost:1437/tests/combobox-fixture.html");
    const combo = comboPage.getByRole("combobox", { name: "角色选择" });
    await combo.click();
    const comboContent = comboPage.locator('[data-slot="combobox-content"]');
    await expectVisibleImmediately(comboContent);
    await closeWithoutFrames(comboPage, comboContent);
    await comboContent.waitFor({ state: "hidden" });
    assert.equal(await combo.evaluate(el => el === document.activeElement), true);
    await comboPage.close();
    const dialogTrigger = page.getByRole("button", { name: "Dialog", exact: true });
    for (let index = 0; index < 5; index++) {
      await dialogTrigger.click();
      await page.locator('[data-slot="dialog-content"]').waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.locator('[data-slot="dialog-content"]').waitFor({ state: "hidden" });
      await page.waitForFunction(el => el === document.activeElement, await dialogTrigger.elementHandle());
    }
    await page.close();
  }
  console.log("PASS overlays render without animation frames and restore focus on Escape in both motion modes");
} finally { await browser.close(); }
});

// WKWebView can stop delivering animation frames when the window is covered.
// Verify that a closed surface disappears even while Base UI defers unmount.
async function closeWithoutFrames(page, ...surfaces) {
  await page.evaluate(() => {
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    let id = 0;
    const waiting = new Map();
    window.requestAnimationFrame = callback => {
      waiting.set(--id, callback);
      return id;
    };
    window.cancelAnimationFrame = key => {
      if (!waiting.delete(key)) cancel.call(window, key);
    };
    window.resumeFrames = () => {
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
      for (const cb of waiting.values()) window.requestAnimationFrame(cb);
      delete window.resumeFrames;
    };
  });
  try {
    await page.keyboard.press("Escape");
    for (const surface of surfaces) assert.equal(await surface.isVisible(), false, surface.toString());
  } finally {
    await page.evaluate(() => window.resumeFrames());
  }
}

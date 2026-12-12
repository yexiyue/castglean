import { expect, test } from "@playwright/test";

const collapseArrow = "M10.75 5.75 L8.5 8 L10.75 10.25";
const expandArrow = "M8.5 5.75 L10.75 8 L8.5 10.25";

function toggleAndObserveArrow(toggle, target) {
  return toggle.evaluate(
    (button, finalPath) =>
      new Promise((resolve) => {
        const svg = button.querySelector("svg");
        const paths = new Set();
        const observer = new MutationObserver(() => {
          const path = svg.querySelector("path").getAttribute("d");
          paths.add(path);
          if (path === finalPath) {
            observer.disconnect();
            resolve([...paths]);
          }
        });
        observer.observe(svg, {
          attributeFilter: ["d"],
          childList: true,
          subtree: true,
        });
        button.click();
      }),
    target,
  );
}

test("panel arrows follow reduced motion changes in an open workspace", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1");
  const directory = page.getByRole("button", { name: "目录", exact: true });
  await expect(directory).toHaveAttribute("aria-expanded", "true");
  await expect(directory.locator("svg path")).toHaveAttribute("d", collapseArrow);

  // The media event replaces the animated path with a static one, or vice versa.
  async function changeMotion(reducedMotion) {
    const previous = await directory.locator("svg path").elementHandle();
    await page.emulateMedia({ reducedMotion });
    await page.waitForFunction((path) => !path.isConnected, previous);
  }
  await changeMotion("reduce");
  const reducedPaths = await toggleAndObserveArrow(directory, expandArrow);
  await expect(directory).toHaveAttribute("aria-expanded", "false");
  expect(reducedPaths).toEqual([expandArrow]);

  await changeMotion("no-preference");
  const animatedPaths = await toggleAndObserveArrow(directory, collapseArrow);
  await expect(directory).toHaveAttribute("aria-expanded", "true");
  expect(
    animatedPaths.some((path) => path !== expandArrow && path !== collapseArrow),
  ).toBe(true);
});

test("the chapter directory keeps its state while the character view is open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1");
  const directory = page.getByRole("button", { name: "目录", exact: true });
  await expect(directory).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "工程角色", exact: true }).click();
  await expect(directory).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+b");
  await page.getByRole("button", { name: "章节制作", exact: true }).click();
  await expect(directory).toHaveAttribute("aria-expanded", "true");
});

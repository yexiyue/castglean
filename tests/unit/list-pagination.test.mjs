import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { LIST_PAGE_SIZES, pageList } from "../../src/lib/list-pagination";

const pages = (page, pageCount) =>
  pageList(page, pageCount).map((token) => token.page ?? "…");

test("a single page lists only itself and never an ellipsis", () => {
  assert.deepEqual(pages(0, 1), [0]);
  assert.deepEqual(pages(0, 0), [0]);
});

test("short lists show every page without ellipses", () => {
  assert.deepEqual(pages(0, 2), [0, 1]);
  assert.deepEqual(pages(1, 2), [0, 1]);
  assert.deepEqual(pages(1, 3), [0, 1, 2]);
  assert.deepEqual(pages(2, 5), [0, 1, 2, 3, 4]);
});

test("the current page keeps one neighbour on each side with ellipses beyond", () => {
  assert.deepEqual(pages(4, 10), [0, "…", 3, 4, 5, "…", 9]);
});

test("ellipses collapse near the first and last page", () => {
  assert.deepEqual(pages(0, 8), [0, 1, "…", 7]);
  assert.deepEqual(pages(1, 8), [0, 1, 2, "…", 7]);
  assert.deepEqual(pages(2, 8), [0, 1, 2, 3, "…", 7]);
  assert.deepEqual(pages(3, 8), [0, "…", 2, 3, 4, "…", 7]);
  assert.deepEqual(pages(6, 8), [0, "…", 5, 6, 7]);
  assert.deepEqual(pages(7, 8), [0, "…", 6, 7]);
});

test("an out-of-range page is clamped to the list bounds", () => {
  assert.deepEqual(pages(-3, 5), [0, 1, "…", 4]);
  assert.deepEqual(pages(99, 5), [0, "…", 3, 4]);
});

test("the first and last page always stay reachable", () => {
  for (let pageCount = 1; pageCount <= 12; pageCount += 1) {
    for (let page = -2; page <= pageCount + 2; page += 1) {
      const label = `pageList(${page}, ${pageCount})`;
      const tokens = pageList(page, pageCount);
      const numbers = tokens.flatMap((token) => (token.page === undefined ? [] : [token.page]));
      assert.equal(numbers[0], 0, label);
      assert.equal(numbers.at(-1), pageCount - 1, label);
      assert.equal(new Set(tokens.map((token) => token.key)).size, tokens.length, `${label} keys are unique`);
      for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (token.page !== undefined) continue;
        // 省略号只在中间，且两侧页码不相邻。
        assert.ok(index > 0 && index < tokens.length - 1, label);
        assert.ok(tokens[index + 1].page - tokens[index - 1].page > 1, label);
      }
      for (let index = 1; index < numbers.length; index += 1)
        assert.ok(numbers[index] > numbers[index - 1], `${label} is ascending`);
    }
  }
});

test("the footer hides pagination on a single page and offers row counts only with multiple pages", () => {
  const footer = readFileSync("src/components/resource-list.tsx", "utf8");
  assert.match(footer, /const paginated = pageCount > 1;/);
  // 页码直接放在底栏里并贴齐右缘：原语的整块居中由 mr-0 w-auto 覆盖。
  assert.match(footer, /data-slot="list-pagination"[\s\S]{0,160}justify-between/);
  assert.match(footer, /\{paginated \? \(\s*<Pagination\b/);
  assert.match(footer, /<Pagination[\s\S]{0,220}className="mr-0 w-auto"/);
  assert.match(footer, /\{paginated \? \(\s*<div[^>]*>\s*<Label\b/);
  assert.equal(LIST_PAGE_SIZES[0], 20, "the smallest row count is the default page size");
});

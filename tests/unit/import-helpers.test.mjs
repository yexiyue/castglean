import assert from "node:assert/strict";
import { test } from "vitest";
import {
  compareNaturalFilenames,
  extractSingleLineExcerpt,
  formatSamplePreview,
  hasGarbledSamples,
  inferBookTitle,
  isSupportedEncoding,
  shouldAutoSortFilenames,
  stripTxtExtension,
} from "../../src/lib/import-helpers.ts";

test("validates supported TXT encodings and strips .txt extensions", () => {
  assert.equal(isSupportedEncoding("utf-8"), true);
  assert.equal(isSupportedEncoding("gb18030"), true);
  assert.equal(isSupportedEncoding("gbk"), true);
  assert.equal(isSupportedEncoding("latin1"), false);
  assert.equal(stripTxtExtension("山海长卷.TXT"), "山海长卷");
});

test("detects replacement characters in encoding samples", () => {
  assert.equal(hasGarbledSamples(["第一章 山雨", "第二章 来客"]), false);
  assert.equal(hasGarbledSamples(["第一章", "乱码\uFFFD正文"]), true);
});

test("trims leading and trailing blank lines without collapsing internal paragraphs", () => {
  assert.equal(
    formatSamplePreview("\n  \r\n第一段。\n\n第二段。\n   \n"),
    "第一段。\n\n第二段。",
  );
  assert.equal(formatSamplePreview("单行正文"), "单行正文");
});

test("extracts a clean single-line excerpt preferring the middle sample over header boilerplate", () => {
  assert.equal(
    extractSingleLineExcerpt([
      "来源：公开样例\n说明：测试文本",
      "\n  远山薄雾渐散，晨风拂过石阶。\n\n第二段。",
      "样例结束",
    ]),
    "远山薄雾渐散，晨风拂过石阶。",
  );
  assert.equal(
    extractSingleLineExcerpt(["", "   ", "仅结尾有文字"]),
    "仅结尾有文字",
  );
  assert.equal(extractSingleLineExcerpt(["  第一行   正文  "]), "第一行 正文");
  assert.equal(extractSingleLineExcerpt([]), "");
});

test("sorts numbered multi-volume filenames naturally while preserving unnumbered order", () => {
  const names = [
    "山海长卷_1501-2000章.txt",
    "山海长卷_1001-1500章.txt",
    "山海长卷_501-1000章.txt",
    "山海长卷_1-500章.txt",
  ];
  assert.equal(
    shouldAutoSortFilenames(names.map((filename) => ({ filename }))),
    true,
  );
  const sorted = [...names].sort(compareNaturalFilenames);
  assert.deepEqual(sorted, [
    "山海长卷_1-500章.txt",
    "山海长卷_501-1000章.txt",
    "山海长卷_1001-1500章.txt",
    "山海长卷_1501-2000章.txt",
  ]);
  assert.equal(
    shouldAutoSortFilenames([
      { filename: "序章.txt" },
      { filename: "正文.txt" },
      { filename: "番外.txt" },
    ]),
    false,
  );
});

test("infers a clean book title from multi-volume filenames without mangling unrelated titles", () => {
  assert.equal(inferBookTitle([]), "");
  assert.equal(inferBookTitle([{ filename: "山海之间.TXT" }]), "山海之间");
  assert.equal(
    inferBookTitle([
      { filename: "山海长卷_1501-2000章.txt" },
      { filename: "山海长卷_1001-1500章.txt" },
    ]),
    "山海长卷",
  );
  assert.equal(
    inferBookTitle([
      { filename: "公开样本_第1卷.txt" },
      { filename: "公开样本_第2卷.txt" },
      { filename: "公开样本_第14卷.txt" },
    ]),
    "公开样本",
  );
  assert.equal(
    inferBookTitle([
      { filename: "山海之间 01.txt" },
      { filename: "山海之间 02.txt" },
    ]),
    "山海之间",
  );
  assert.equal(
    inferBookTitle([
      { filename: "青岚纪事.txt" },
      { filename: "青山行记.txt" },
    ]),
    "青岚纪事",
  );
  assert.equal(
    inferBookTitle([
      { filename: "apple.txt" },
      { filename: "apricot.txt" },
    ]),
    "apple",
  );
  assert.equal(
    inferBookTitle([
      { filename: "first.txt" },
      { filename: "second.txt" },
    ]),
    "first",
  );
  assert.equal(
    inferBookTitle([
      { filename: "第一卷.txt" },
      { filename: "第二卷.txt" },
    ]),
    "第一卷",
  );
});

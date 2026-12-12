import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = (path) => readFileSync(path, "utf8");

// 模型中心的语音合成模型与音色设计引擎、音色中心的预置音色与我的音色，
// 四处列表都建立在共享骨架上。
const lists = [
  "src/components/models/model-center.tsx",
  "src/components/voices/design-resources.tsx",
  "src/components/voices/voice-library-rows.tsx",
];

test("resource lists share one table, card and pagination skeleton", () => {
  for (const path of lists) {
    const list = source(path);
    assert.match(list, /from "@\/components\/resource-list"/, `${path} must use the shared skeleton`);
    assert.match(list, /<ListTable[\s>]/, `${path} must render its table through ListTable`);
    assert.match(list, /<ListCards[\s>]/, `${path} must render its cards through ListCards`);
    assert.match(list, /<ListCard\b/, `${path} must render each card through ListCard`);
    assert.match(list, /<ListPagination\b/, `${path} must render pagination through ListPagination`);
  }
});

// WebKit（macOS 桌面 WebView）忽略表格行上的 position: relative，覆盖层会
// 逃出整行铺满窗口，点击任何位置都触发行内操作。因此表格的整行可点必须
// 用行级 onClick 实现，不得回到「首格按钮 ::after 铺满整行」的写法；
// 铺满整卡的覆盖层按钮只属于卡片。
test("resource list rows use a row-level click instead of a stretched overlay", () => {
  for (const path of lists) {
    const list = source(path);
    assert.ok(
      !/after:absolute[^\n"]*after:inset-0/.test(list),
      `${path} must not use a stretched ::after overlay`,
    );
    assert.ok(
      !/["\s]absolute inset-0/.test(list),
      `${path} must not stretch an overlay over table rows`,
    );
    assert.match(
      list,
      /<TableRow[\s\S]*?onClick=\{\(event\) =>\s*openFromRow\(event,/,
      `${path} needs the shared row-level click handler`,
    );
  }

  const table = source("src/components/ui/table.tsx");
  const row = table.slice(table.indexOf("function TableRow"));
  assert.ok(
    !/interactive\s*&&\s*"relative"/.test(row),
    "table rows must not rely on position: relative",
  );

  const skeleton = source("src/components/resource-list.tsx");
  assert.match(
    skeleton,
    /export function openFromRow\([\s\S]*?closest\("button, a, input, \[role='checkbox'\]"\)/,
    "the shared row handler must skip interactive descendants",
  );
  assert.match(
    skeleton,
    /data-slot="list-card-open"[\s\S]*?absolute inset-0/,
    "cards open through one full-card overlay button",
  );
});

test("row progress is painted as a row background so it survives WebKit", () => {
  // 表格行在 WebKit 不可定位，不能靠行内绝对定位的子元素画进度条。
  const table = source("src/components/ui/table.tsx");
  const row = table.slice(table.indexOf("function TableRow"), table.indexOf("const headVariants"));
  assert.match(row, /"list-progress"/);
  assert.match(row, /"--list-progress":/);
  const skeleton = source("src/components/resource-list.tsx");
  assert.match(skeleton, /progressClass\(progress\)/);
  const css = source("src/index.css");
  const utility = css.slice(css.indexOf("@utility list-progress"));
  assert.match(utility.slice(0, 400), /background-image: linear-gradient/);
});

test("the voice creation page embeds the design engine list in its named, natural-height mode", () => {
  // 创建音色页在所选引擎未就绪时内嵌这张家目录：区域名称是读屏与回归的定位点；
  // 嵌在随页面滚动的表单里时不能占满剩余高度、内部滚动或带分页底栏。
  const page = source("src/components/voices/voice-studio-page.tsx");
  assert.match(page, /<DesignResources[\s\S]*?\bembedded\b[\s>]/);
  const list = source("src/components/voices/design-resources.tsx");
  assert.match(list, /embedded \? \([\s\S]{0,200}<section aria-label=\{label\}/);
  assert.match(list, /fill=\{!embedded\}/);
  assert.match(list, /!embedded && engines\.length > 0/);
});

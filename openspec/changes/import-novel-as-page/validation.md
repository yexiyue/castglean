# 导入页面验证

2026-12-08，本地开发验证。合成宿主（`?fixture=desktop`）与浏览器目验，不代表真实窗口。

## 提交前复核

- 独立导入页用例共 10 项通过。新增覆盖从全局搜索打开草案后返回搜索按钮，以及在书架和导入页拖放后、宿主校验回执返回前离开。两处迟到回执均释放选择，创建与导入命令调用次数均为零。
- 导入、删书、候选移除、音色删除和连接设置的合成宿主回归合计 30 项通过。前端构建、lint、130 项单测与两个变更的 OpenSpec 严格校验通过。
- 下文基线对照中的两项失败已复验通过。`navigation-links` 检查实际承载焦点环的 `::after`。`desktop-polish` 将布局巡检拆成 8 个独立用例，全部 128 组通过。

## 自动化

- `pnpm exec tsc --noEmit`、`pnpm build`、`pnpm lint` 通过。Biome 报告 14 条既有组件样式警告，数量与改动前一致。
- `pnpm test` 29 个文件 130 项通过（含同日另一变更新增的 3 项）。
- `pnpm i18n:extract`：本变更新增文案英文齐全；目录里唯一未翻译的一条「已移除候选「{0}」」来自音色候选组件，不属于本变更。
- `openspec validate import-novel-as-page --strict` 通过。

## 合成宿主 e2e

新增 `e2e/workspace/import-page.spec.mjs` 7 项通过：

- 书架页头进入导入页，不打开文件选择器（0 次 `local_source_select`、无对话框），没有文件时不显示工程名称与主操作；取消系统文件选择停留在页面；窗口后退回到书架并聚焦「导入小说」。
- 直开 `/import` 与刷新都不重放文件选择或提交。
- 14 个文件时拖放区收为继续添加条，页头「导入 14 个文件」在列表滚到底部后仍在视口内；工程名称为空时校验失败并把焦点移到输入框；导入成功后后退回到书架。
- 章节标题菜单「追加原文文件」进入导入页，显示「导入到」与目标书名、不显示工程名称；后退回到原工程并聚焦章节标题按钮。
- 在 `/import` 上拖入：全窗口提示出现与消失，非 TXT 显示格式错误且不产生待确认条目，单个 UTF-8 直接导入并打开书籍。
- 批量导入进行中点击侧栏目的地与窗口后退都停留在导入页，批次继续完成且不重复提交。
- 1024×680 下 `/import` 在运行环境、语言、主题的 8 种组合里页面不横向溢出，容器内没有被裁掉的内容（超长文件名与无空格长串）。该检查逐元素比较 `scrollWidth` 与 `clientWidth`，排除读屏专用文本与表单控件；它发现了文件名被截断的问题，已改为换行。

迁移后的既有用例通过，共 20 项：`import-drop`、`import-preview`、`batch-import-recovery`（2）、`book-management`（3）、`desktop-workflow`、`action-feedback`（3）、`chapter-direct-editing`、`directory-inspectors`（2）、`segment-route-recovery`、`unified-workspace`、`structure-actions`、`settings-guide`。流程不变，只是先进入页面再点「选择 TXT 文件」，提交按钮换成带计数的页头主操作；`batch-import-recovery` 增加断言「文件级失败只在所属文件下方出现一次」。

书架不再显示已打开工程切换，`segment-route-recovery` 与 `unified-workspace` 原来经切换器回到工程，改为点击书籍卡片。卡片落在工程首页而不是上次分区，`unified-workspace` 随之多点一次「制作结果」。

外壳相关用例 9 项通过：`workspace-chrome`、`page-state-anchoring`、`project-navigation`（2）、`icon-navigation`、`narrow-panel-return`、`directory-search-route`（2）。

## 与基线对照

两项失败在 `3ded4fc9` 的导出副本上单独复跑过（副本用独立端口，探针确认它仍是旧行为：点击「导入小说」直接打开文件选择器）：

| 用例 | 当前工作区 | HEAD 副本 | 结论 |
| --- | --- | --- | --- |
| `navigation-links` | 3 次重复都失败在第 34 行 | 失败在第 34 行 | 存量：未完成草案卡片的 `:focus-visible` 与焦点环断言。首轮曾有一次在第 27 行超时（回车打开工程首页），按原顺序重放 8 次、用例重跑 3 次均未再现，属于用例在 `goto` 后不等页面稳定就按键的时序抖动 |
| `desktop-polish` | 巡检矩阵跑满 180 秒，停在 `desktop en light` 第 5 个页面 | 同样跑满 180 秒，停在同一组的第 7 个页面 | 存量：矩阵页面数超过单用例时限。`/import` 加入矩阵后多 8 次页面加载；超时前它已通过 7 种组合的溢出检查，完整覆盖由上面的独立用例承担 |

没有跑全量套件。

## 浏览器目验

书架页头（搜索与导入主按钮、无工程切换、无导入卡片、空态文案）、`/import` 的空态、多文件、失败行、拖入态与进行中，中英、亮暗、1360×900 与 1024×680；入口与焦点归还另用脚本断言 `document.activeElement`。截图在本地忽略目录 `src-tauri/target/import-page-verify/`。

## 实现中修正的问题

- 没有文件时出现过空的工程名称输入框，改为选到文件后才显示。
- 文件级失败同时在顶部横幅重复，改为只在所属文件下方显示。
- 焦点归还失败：匹配优先用了 Base UI 生成的 `id`，重新挂载后 `id` 会变；改为优先 `title`。
- 长文件名被截断且没有悬停提示，改为换行；编码预览里无空格的长串同样换行。

## 未验证

真实文件选择器、真实原生拖放、真实窗口里的焦点归还与进行中后退，列入[统一验收清单](../../../docs/knowledge/plans/native-acceptance-checklist.md#1-导入与书架)。Windows 与 Linux 未跑。

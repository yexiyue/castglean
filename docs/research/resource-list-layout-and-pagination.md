# 资源列表的排版、表格与分页：设计方案调研

> 2026-12-19 更新。以下保留当时的界面记录。行底进度已由[状态列进度环和详情进度条](../../openspec/changes/streamline-desktop-listening/research.md)替代。

日期：2026-12-09。背景：模型中心（语音合成模型、音色设计引擎）与音色中心（预置音色、我的音色）是同一类共享资源目录，但由三套写法拼成，表格、工具栏、底栏和卡片互不一致。本调研记录现状审计、可复用的官方组件、主流设计系统与同类产品的做法，作为变更 [`unify-resource-lists`](../../openspec/changes/unify-resource-lists/proposal.md) 的依据。

**状态**：调研完成，方案已由用户拍板并于 2026-12-09 实现（Chromium 回归与无头 WebKit 截图已核对，macOS 原生窗口未验），见文末「实现与验证」。设计取舍见 [design.md](../../openspec/changes/unify-resource-lists/design.md)，沉淀后的规则见[决定记录](../knowledge/decisions/resource-list-layout.md)。

## 结论

1. 不一致的根源是模型中心用了更早的手写网格，而音色表格是后来按规格重建的。统一方向是把音色表格的做法提成共享骨架，四处列表共用。
2. shadcn 官方已经提供了骨架需要的全部零件：`Table`、`Pagination`、`Select`、`ToggleGroup`、`Item`、`Tooltip`。项目只缺 `toggle-group`，一条命令可加。自己写的只有把它们拼起来的容器、工具栏、底栏和页码收敛。
3. 官方文档建议数据表配 TanStack Table，但本项目四张表没有排序和列调整，分页只是一次 `slice`，引入不省事。
4. 分页有两大家族：数字页码（Primer、Pajamas、MUI、Ant Design、Hugging Face）与仅前后翻页（Polaris、Pajamas 的 keyset 变体）。数字页码便于直接跳转，用户选了它。
5. 单页时隐藏分页有三家明文规定（Pajamas、Primer、Ant Design 的 `hideOnSinglePage`）。现有音色表格在只有 3 行时仍显示翻页，属于多余。
6. 任务导向的表格用分页优于无限滚动：有位置感、可恢复、键盘友好。NN/g 的结论是无限滚动适合发现式的非结构化信息流。
7. 同类产品的列表大多是扁平行加分隔线，不包描边卡片。本项目的描边容器保留，理由是官方数据表块和现有音色表格都是这个形态，内部滚动也需要一条明确边界。

## 现状审计

依据 2026-12-09 在浏览器夹具中的截图与源码（`develop` 的 `19fbc838`）。

| 维度 | 模型中心（语音合成、音色设计） | 音色中心（预置、我的） |
| --- | --- | --- |
| 列表实现 | `div` 网格，表头为 `aria-hidden` | 真实 `<table>` |
| 容器与滚动 | 无描边，整页滚动，表头会滚走 | 描边圆角容器，内部滚动，粘性表头 |
| 底栏 | 无 | 独立分页条 |
| 工具栏 | 搜索 + 视图下拉 | 预置与我的各一种排法，搜索框宽度、对齐和间距不同 |
| 行尾 | 箭头 | 预置是播放图标，实际打开详情 |
| 状态 | 已就绪与下载中同为 `secondary` 徽章 | 不适用 |
| 卡片 | 最小宽 300，悬停变边框，「管理模型」按钮 | 最小宽 240，悬停加阴影，标题按钮与「打开试听配置」按钮做同一件事 |
| 数值对齐 | 音色数量左对齐 | 等宽数字但左对齐 |

分页条的四个问题：

- 单页时仍显示「上一页 1 下一页」。
- 已选数量在工具栏和底栏各出现一次，措辞不同（「个」和「项」）。
- 页码固定三个，到不了首页和末页。
- 换页后列表停在原滚动位置，新页从底部开始显示。

## 可复用的官方组件

项目锁定 shadcn CLI 4.23.0（Base Nova + Base UI）。

| 需要 | 官方件 | 项目状态 | 依据 |
| --- | --- | --- | --- |
| 表格 | `Table` 系列 | 已安装 | [Table 文档](https://ui.shadcn.com/docs/components/base/table) |
| 页码 | `Pagination` 系列 | 已安装 | [Pagination 文档](https://ui.shadcn.com/docs/components/base/pagination)，含「仅图标 + 每页行数」示例，说明写明适合数据表 |
| 每页行数 | `Select` 小号 | 已安装 | `dashboard-01` 块的写法 |
| 视图切换 | `ToggleGroup` | 未安装 | shadcn 选型表把「2 到 5 个选项间切换」指向它 |
| 卡片 | `Item` 系列 | 已安装 | 导入页已用 |
| 悬停提示 | `Tooltip` | 已安装 | 侧栏已用 |

`dashboard-01` 块（Registry 项 `@shadcn/dashboard-01`）是官方的完整数据表示例，用 `pnpm exec shadcn view` 读取：

- 表格包在 `overflow-hidden rounded-lg border` 容器里，表头 `sticky top-0 z-10 bg-muted`。
- 工具栏左侧切换视图，右侧放列显示菜单和主操作。
- 底栏在表格容器下方单独一行：左侧是选中行数和「Rows per page」下拉，右侧是「Page X of Y」加首页、上一页、下一页、末页四个图标按钮。
- 这个块依赖 TanStack Table 的 v9 预览接口，并带入拖拽排序与 zod，不适合整体照搬。

## 设计系统的规定

「核对」一栏标明证据来源：直接抓取是我读取官方页面得到的；子代理核对是后台调查读取页面并给出链接的。

| 系统 | 规定 | 出处 | 核对 |
| --- | --- | --- | --- |
| Carbon | 分页条由每页条数、范围、当前页、前后按钮组成；放在表格正下方且不留间距；「拿不准就右对齐」；「不要多余地使用分页」；窄屏收起每页条数选择 | [Pagination usage](https://carbondesignsystem.com/components/pagination/usage/) | 直接抓取 |
| GitLab Pajamas | 「超过 20 项的列表需要在页面底部分页」；总数不超过每页上限时不渲染分页；偏移量变体显示页码，首页与末页的链接从不被截断 | [Pagination](https://design.gitlab.com/components/pagination) | 直接抓取 |
| GitHub Primer | 「内容只够一页时不要渲染分页」；用 `nav` 地标加 `aria-current="page"`；窄视口不能隐藏页码链接（WCAG 1.4.10）；分页动态加载内容时把焦点移到新内容开头 | [Guidelines](https://primer.style/product/components/pagination/guidelines/)、[Accessibility](https://primer.style/components/pagination/accessibility/) | 直接抓取 |
| MUI | `TablePagination` 默认显示「1–10 of 100」、每页行数 `[10, 25, 50, 100]`、「可选项不足两个时不显示下拉」；`Pagination` 的 `boundaryCount` 与 `siblingCount` 默认都是 1 | [TablePagination API](https://mui.com/material-ui/api/table-pagination/) | 直接抓取；`Pagination` 默认值为子代理核对 |
| Ant Design | 表格分页默认在右下角；总数超过 50 才默认显示每页条数；`hideOnSinglePage` 单页隐藏翻页；`bordered` 默认关闭 | [Table](https://ant.design/components/table)、[Pagination](https://ant.design/components/pagination) | 直接抓取；`pageSizeOptions` 与 `showQuickJumper` 为子代理核对 |
| Atlassian | 数字页码加前后按钮，超出阈值用省略号；小屏最多 7 个页码，大屏最多 14 个；用 `aria-label` 改善读屏体验 | [Pagination usage](https://atlassian.design/components/pagination/usage/) | 直接抓取 |
| Shopify Polaris | 只有前后翻页和中间的文字标签，没有页码；后继的 Web Components 不再提供独立分页组件，改用表格内置分页 | [Pagination.tsx](https://github.com/Shopify/polaris/blob/main/polaris-react/src/components/Pagination/Pagination.tsx) | 子代理核对 |
| Base UI | `ToggleGroup` 为一组切换按钮提供共享状态，`multiple: false` 时是单选（对齐方式切换示例） | [ToggleGroup](https://base-ui.com/react/components/toggle-group) | 子代理核对 |

NN/g 关于无限滚动的结论来自检索摘要，未逐条核对原文：无限滚动适合发现式、无特定目标的非结构化信息流，不适合有明确目标的查找任务。

## 同类产品的做法

以下条目来自后台调查，「核实」一栏保留其结论：读到官方页面或源码的标「已核实」，读不到的标「未核实」。

| 产品 | 列表形态 | 工具栏 | 行内状态 | 点击行 | 分页 | 核实 |
| --- | --- | --- | --- | --- | --- | --- |
| ElevenLabs 音色库 | 卡片网格（未核实） | 页签、搜索、筛选、排序 | 每个音色点击即播样本 | 播放样本，提供采用操作 | 未发现分页 | 搜索与筛选为已核实（[文档](https://elevenlabs.io/docs/eleven-creative/voices/voice-library)），布局未核实 |
| Azure 语音库 | 画廊列表 | 关键词与语言筛选 | 右侧面板试听 | 右侧面板「Try it out」 | 不适用 | 已核实（[快速入门](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/get-started-text-to-speech)） |
| Google Cloud TTS | 一张长表 | 无筛选 | 每行一个样本列 | 无 | 无，单页到底 | 已核实（[文档](https://docs.cloud.google.com/text-to-speech/docs/voices)） |
| LM Studio | 目录列表 | 搜索栏 | 下载进度 | 模型详情页 | 文档未说明 | 搜索为已核实（[文档](https://lmstudio.ai/docs/app/basics/download-model)），进度未核实 |
| Ollama | 纵向列表 | 排序下拉与筛选面板 | 拉取数、参数量、标签 | 详情页 | 「显示更多」 | 已核实（[搜索页](https://ollama.com/search)） |
| Open WebUI 模型管理 | 非表格列表 | 搜索与筛选菜单 | 每行启用开关 | 进入编辑页 | 无 | 已核实（[源码](https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/components/admin/Settings/Models.svelte)） |
| Hugging Face | 卡片列表 | 搜索与左侧筛选 | 下载量、点赞数 | 模型页 | 数字页码 | 已核实（[模型页](https://huggingface.co/models)） |

Vercel、Linear 与 GitHub Models 的界面没有公开文档可读，未核实。SAP Fiori 的页面无法读取，「增长表优于分页」的说法未核实。

观察：

- 搜索在列表左上方是共识；筛选要么是左侧栏，要么是行内下拉。
- 已核实的几个产品都不给列表包描边卡片。
- 详情呈现有已核实的两种：右侧面板（Azure）和进入编辑页（Open WebUI）。本项目保持居中弹窗，三处弹窗已是同一结构。
- 分页形态分成数字页码与仅前后翻页两族；小库用「显示更多」或不分页。

## 用户已拍板（2026-12-09）

| 决定 | 选项 | 未选的备选 |
| --- | --- | --- |
| 底栏翻页控件 | 数字页码：上一页、下一页加页码，首页与末页恒可见 | 官方数据表块形态（第 X 页共 Y 页加四个图标）；仅前后翻页 |
| 视图切换 | 相邻的两个图标按钮，单击切换 | 保留「视图 ▾」下拉 |
| 详情呈现 | 保留居中弹窗 | 右侧详情面板；主从两栏 |

用户同时要求优先使用 shadcn 或网上的现成组件，不重复造轮子。

## 采用的方案

```
页头（页签 + 主操作）                                  已一致，不动
──────────────────────────────────────────────────────
搜索 …  [模型筛选]                 [批量操作] [表格|卡片]
┌────────────────────────────────────────────────────┐
│ 表头（粘住）                                         │
│ 行 · 行 · 行                          内部滚动       │
└────────────────────────────────────────────────────┘
共 150 项  每页 [20 ▾]         ‹ 上一页 1 … 7 8 9 … 50 下一页 ›
```

- 四处列表共用：语音合成模型、音色设计引擎、预置音色、我的音色。
- 单页时底栏只留「共 N 项」；每页行数只在条目数超过 20 时出现。
- 页码窗口取首页、末页、当前页及前后各一页。
- 状态按是否需要关注分级：已就绪与未下载用文字，其余用徽章。
- 可比较数值右对齐，行尾统一为箭头。
- 卡片用官方 `Item`，每张卡只有一个打开入口。

详细取舍与备选方案见 [design.md](../../openspec/changes/unify-resource-lists/design.md)。

## 实现与验证（2026-12-09）

按上面的方案实施，`develop` 工作区未提交。与调研阶段的设想有四处不同，均已回写到 design.md：

- 数值右对齐的变体命名为 `alignText`，不叫 `align`：后者与单元格的废弃 HTML `align` 属性撞名，类型不通过。
- 行底进度不在 `ui/table.tsx` 里写行内渐变，而是提取为 `list-progress` 工具类加 `--list-progress` 变量，表格行与卡片共用。
- 卡片的打开入口从「标题区」改为铺满整卡的覆盖层按钮：标题区带上说明后命中区域不规则；说明随后改为独占一行，避免被右侧状态挤成窄列。
- 「我的音色」的任务面板从底栏上方移到工具栏之后，与预置音色一致。

调研没有预见到、实施中由截图或回归发现并修正的问题：

- 模型页与设计引擎页的列表包裹层缺少 `min-h-0`。模型只有 7 个时看不出来；注入 25 条后，表格高 862 px、底栏被顶出 680 px 的窗口。补上后表格收到 354 px，列表在内部滚动。
- 表头「选择本页全部音色」此前只选中本页最后一行（循环逐条提交，每次都基于旧的已选列表）。新回归用例发现，改为批量提交。
- 英文总数在单条时显示「1 items」，改用复数形式。
- 预置音色卡片的长模型名溢出到相邻卡片，网格项补 `min-w-0`。

全量浏览器回归（295 项，Chromium，隔离夹具）首轮跑出 12 项失败，逐项对照 HEAD 导出副本（`19fbc838`）定性：

- 6 项是[已知存量或负载敏感](../knowledge/lessons/e2e-baseline-and-load-sensitivity.md)：`chapter-agent`、`chapter-voice-picker`、`whitespace-route`、`shortcut-help`、`theme-contrast`，以及 `panel-toggle-motion` 第 49 行的箭头补间。
- 3 项 `book-management` 在基线的同一行以同一原因失败（「TXT 导入方式」已不是输入元素），属存量。
- 1 项 `resource-states` 第 20 行由同一工作区另一项未提交改动引入：模型中心的「本机模型推荐」面板在目录读取失败时仍显示「Kokoro」。本次的列表在该状态下正确进入错误态。
- 2 项是本次改动引入的回归，均已修正并复跑通过：
  - `voice-export-progress`：工具栏右侧操作组在换行后靠左，已选数量从 2 变 1 时文字变窄，把右边的导出按钮拉偏 2.8 px；状态文字换行时按钮又上下偏 2 px。基线的按钮全程不动。改为操作组靠右锚定（`ml-auto`），导出控件固定 32 px 高、按钮距顶 2 px。
  - `desktop-workflow`：`DesignResources` 还被创建音色页内嵌使用（所选引擎未就绪时列出该引擎），重写时只按模型中心的场景处理，丢了「音色设计引擎」区域名称，还套上了整页列表的内部滚动、最小高度与分页底栏。新增内嵌模式：保留区域名称，表格按内容撑高并随页面滚动，不分页。

证据：

- `pnpm lint`、`pnpm build`、`pnpm test`（143 条）通过；新增单测 `tests/unit/resource-list-rows.test.mjs`、`tests/unit/list-pagination.test.mjs`。
- 新增 `e2e/settings/resource-list-layout.spec.mjs` 七个用例，迁移 `e2e/settings/resource-layout.spec.mjs` 与 `e2e/workspace/page-state-anchoring.spec.mjs`，均通过。
- 修正两处回归后，复跑模型、音色与创建音色三个页面相关的 25 个 spec 共 47 项：46 项通过，只剩上述 `resource-states`。
- Chromium 与无头 WebKit 各 16 个视图的截图核对：宽窗、1024×680、520 宽、暗色、英文。行底进度在无头 WebKit 下按预期绘制，上一节所列的首项疑虑已消除。
- 鼠标点开详情再关闭后的焦点在 WebKit 下回到页面本身：macOS 的 WebKit 不因鼠标点击给按钮焦点，属平台既有行为；键盘打开时两个引擎都回到名称按钮。

## 未验证边界

- WKWebView 真实窗口中的行底进度、粘性表头与滚动，列入原生验收清单。
- 同类产品的条目多数来自官方文档而非界面本身，布局细节未逐一核实。
- 真实窗口、Windows WebView2 与读屏未验证。

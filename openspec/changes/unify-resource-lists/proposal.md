# Proposal

## Why

模型中心与音色中心的列表是同一类「共享资源目录」，却由三套写法拼成：语音合成模型和音色设计引擎是手写网格加假表头，整页滚动，没有底栏；预置音色是真实表格，内部滚动并分页；「我的音色」的工具栏又换了排法。同一应用里切换两页，表格容器、滚动方式、工具栏、行尾标识、状态徽章和卡片规格都对不上。

用户 2026-12-09 反馈两页设计风格不一致，要求调研优秀方案后统一排版、表格样式和底部分页组件，可以大改重构，并优先使用 shadcn 等现成组件，不重复造轮子。调研记录见 [resource-list-layout-and-pagination](../../../docs/research/resource-list-layout-and-pagination.md)。

## What Changes

- 四处资源列表（语音合成模型、音色设计引擎、预置音色、我的音色）改用同一个列表骨架：页头下依次为工具栏、列表区、底栏，前两段固定，仅列表区内部滚动；两页的内容宽度与内边距一致。
- 工具栏统一：搜索与筛选在左，批量操作与视图切换在右，同一行高、间距和对齐。
- 视图切换由「视图 ▾」下拉改为相邻的两个图标按钮（表格、卡片），单击切换，当前视图持续可见，名称由悬停提示和无障碍名称提供。
- 表格统一为真实表格：圆角描边容器、粘性表头、行分隔线。模型与设计引擎列表由手写网格迁入。可比较数值右对齐；行尾统一为进入详情的箭头；预置音色的音色 ID 与所属模型改为名称和模型单元格内的次级文字，不再各占一列。
- 状态分级。已就绪与未下载用普通文字。活动行的状态列展示阶段、进度环和可用数值。暂停、部分就绪和失败保留可识别的状态与恢复入口。
- 卡片视图统一用官方 `Item` 组件：同一最小宽度、内距和悬停，每张卡只有一个打开入口。
- 分页底栏统一：左侧计数与每页行数，右侧数字页码。首页和末页的页码恒可见；只有一页时只显示计数；每页行数只在条目数超过最小页长时出现；翻页后列表滚回顶部并向辅助技术播报新范围；筛选变化回到第一页。
- 「我的音色」的已选数量只在工具栏显示一次，表头勾选框在当前页部分选中时显示半选。
- 详情保持居中弹窗，本次不改弹窗的内容与结构。
- 不做：引入 TanStack Table；主从布局或右侧详情面板；无限滚动；列排序、列宽调整和列显示开关；宿主命令与数据格式；详情弹窗内的试听、导出与准备流程。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `desktop-interface-consistency`：新增「资源列表的统一骨架」「单击切换表格与卡片视图」「资源列表的分页底栏」「翻页后的位置与播报」「资源列表的状态与数值呈现」「批量选择的单一计数」六项要求，覆盖模型、设计引擎、预置音色与我的音色四处列表。`complete-voice-center` 中「音色列表的表格交互」对音色表格的要求继续有效，本变更不改动它。

## Impact

- **代码**：新增 `src/components/resource-list.tsx`（列表页容器、工具栏、视图切换、表格与卡片框架、分页底栏）和 `src/hooks/use-list-pagination.ts`；`src/components/models/model-center.tsx`、`src/components/voices/design-resources.tsx`、`voice-library.tsx`、`voice-library-rows.tsx`、`my-voice-library.tsx` 改用骨架；`src/components/models/resource-state-badge.tsx` 调整状态变体；`src/components/ui/table.tsx` 提供数值右对齐变体，活动任务进度由状态列呈现；`src/index.css` 删除 `resource-card-columns`、`resource-model-columns`、`resource-design-columns`、`resource-compact-columns`；删除 `src/components/list-view-menu.tsx` 与 `src/components/voices/voice-table-pagination.tsx`。
- **依赖**：通过项目锁定的 shadcn CLI 新增官方 `toggle-group`（依赖已安装的 `toggle`）；不新增 npm 依赖。
- **测试**：`tests/unit/voice-list-row-click.test.mjs` 的守卫覆盖共享骨架与模型行，新增页码收敛单测；`e2e/settings/resource-layout.spec.mjs` 的网格列断言改为骨架断言，`e2e/workspace/page-state-anchoring.spec.mjs` 改用稳定标记；新增 `e2e/settings/resource-list-layout.spec.mjs` 覆盖四处列表的骨架、分页、视图切换、中英亮暗与 1024×680。
- **文档**：`README.md` 的 `/models` 与 `/voices` 说明、`DESIGN.md` 增加资源列表一节、`docs/engineering.md` 替换旧的网格列约定、知识库决定记录与索引、原生验收清单。
- **不改动**：宿主命令、数据库与数据格式、模型准备与音色导入导出语义、工作区状态的现有键（`listView`、`rowsPerPage`）。
- **验证**：`pnpm lint`、`pnpm build`、`pnpm test`、目标 e2e；浏览器核对四处列表的表格、卡片、分页、空态、中英亮暗与 1024×680；状态列进度与整行点击另用无头 WebKit 核对。真实窗口按统一验收清单另行执行。

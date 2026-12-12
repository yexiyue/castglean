# Tasks

## 1. 共享骨架

- [x] 1.1 用项目锁定的 CLI 新增官方 `toggle-group`，阅读新增文件并确认单项选择的受控用法。`ListView` 类型与切换入口迁到 `src/components/resource-list.tsx` 的 `ListViewToggle`（`ToggleGroup variant="outline"` + `Tooltip`，名称「表格视图」「卡片视图」），删除 `list-view-menu.tsx`。验证：两页各只有一个切换控件，单击切换，按下态可见，键盘与读屏名称正确
- [x] 1.2 `resource-list.tsx` 的 `ListPage`（统一内容列宽与内边距，底部为常驻播放器留白）、`ListToolbar`（左搜索与筛选，右批量操作与视图切换）、`ListTable`（描边容器、内部滚动、粘性表头、等高 `scroll-padding`、最小高度、整行吸附）。验证：模型中心由 `fill="scroll"` 改为 `fill` 后，长列表只在表格内滚动，页头、工具栏和底栏不动
- [x] 1.3 `src/hooks/use-list-pagination.ts`（页长、页码、筛选变化回第一页的渲染期比较）与 `ListPagination`（计数、每页行数、数字页码）。每页行数用官方 `Select` 小号并向上展开，页长 20/50/100；`pageList` 保持首页与末页恒可见、当前页前后各一页；单页只留计数，每页行数只在条目数超过 20 时出现；翻页后列表滚回顶部并播报范围。删除 `voice-table-pagination.tsx`。验证：新增 `pageList` 单测；e2e 在 150 条上检查首页与末页页码可达，3 条时不出现翻页与每页行数
- [x] 1.4 `ui/table.tsx`：`TableRow` 增加 `progress`（行底 3px 进度，用行背景渐变绘制，不使用行内定位）；`TableHead` 与 `TableCell` 增加 `alignText` 变体供数值右对齐。验证：`voice-list-row-click` 守卫通过；Chromium 与无头 WebKit 截图核对进度条和整行点击
- [x] 1.5 `ListCard`：官方 `Item`，统一最小宽度 15rem、内距与悬停；整卡是唯一打开入口（覆盖层按钮），标题行含图标与名称，状态徽章与箭头在右，勾选框在最左，说明独占一行。验证：模型、设计引擎、预置音色、我的音色四种卡片规格一致

## 2. 接入四处列表

- [x] 2.1 模型中心「语音合成」：真实表格（名称、能力、音色数量右对齐、资源状态、箭头），行内进度，底部计数，卡片视图同骨架。删除 `resource-model-columns`。验证：`resource-states` 的读取、失败、重试与搜索无结果状态仍锚定在工具栏下方
- [x] 2.2 音色设计引擎：同一骨架，行点击打开详情弹窗（不再用 `aria-pressed` 切换）。删除 `resource-design-columns`、`resource-compact-columns`、`resource-card-columns`。验证：窄窗口下隐藏次要列后名称与状态仍完整
- [x] 2.3 预置音色：工具栏统一为搜索在左、模型筛选与视图切换在右；列为「音色（名称 + 音色 ID）」「所属模型（模型名称 + 引擎标识）」「箭头」。验证：`resource-states` 的长名称行、`resource-layout` 的详情标题断言通过
- [x] 2.4 我的音色：搜索宽度与对齐同预置页；已选数量只在工具栏显示一次；表头勾选框在部分选中时显示半选，勾选表头一次选中本页全部（修正此前只选中最后一行）；入库时间与录音列右对齐。验证：`voice-batch-selection`、`voice-export-progress`、`desktop-polish`、`desktop-workflow` 的选择断言通过
- [x] 2.5 状态分级：`ResourceStateBadge` 已就绪与未下载改为文字，下载中与准备中用 `secondary`，暂停与部分就绪用 `warning`，失败用 `destructive`；详情弹窗色带沿用。验证：列表与详情弹窗中的同一状态呈现一致
- [x] 2.6 `i18n:extract` 并补齐英文（计数、页码无障碍名称、视图切换提示、每页行数标签）
- [x] 2.7 两个音色列表共用结果区，接入表格与卡片骨架、居中空态和首次读取失败、已有目录刷新与重试
- [x] 2.8 模型中心复用结果区和表格、卡片骨架；书架、朗读顺序、音色候选、文本模型连接与选择、全局搜索和播放列表按原有布局接入首次读取与空态

## 3. 测试

- [x] 3.1 单测：`voice-list-row-click.test.mjs` 的守卫指向共享骨架并覆盖模型与设计引擎行；新增 `pageList` 单测（首页末页恒在、两端省略号、单页、首末页边界）
- [x] 3.2 迁移 e2e：`resource-layout` 的网格列断言改为骨架断言（真实表格、粘性表头、视图切换按钮）；`page-state-anchoring` 中的 `resource-model-columns` 断言改用稳定标记
- [x] 3.3 新增 `e2e/settings/resource-list-layout.spec.mjs`：四处列表的容器、工具栏对齐与底栏位置一致；分页（单页、首页与末页、每页行数、翻页后滚动归零、筛选后回第一页）；视图切换与偏好保留；长列表只在列表区内部滚动、底栏不出窗口；数值右对齐；状态分级；批量选择的单一计数与半选；中英 × 亮暗 × 1024×680 与 520 宽度无横向溢出
- [x] 3.4 `pnpm lint`、`pnpm build`、`pnpm test` 与相关 e2e（`resource-layout`、`resource-states`、`page-state-anchoring`、`desktop-polish`、`desktop-workflow`、`voice-list-interaction`、`voice-batch-selection`、`voice-export-progress`、`voice-delete-focus`）通过；失败项对照基线的同一行定性。（2026-12-09：前三项通过，单测 143 条；全量 e2e 295 项首轮 12 项失败，修正本次引入的 `voice-export-progress` 与 `desktop-workflow` 两项后，相关 25 个 spec 47 项里 46 项通过；`resource-states` 第 20 行由同一工作区另一项未提交改动的「本机模型推荐」面板引起，其余为基线同一行的存量或负载敏感失败，见 `docs/research/resource-list-layout-and-pagination.md`）

## 4. 文档

- [x] 4.1 `README.md` 的 `/models` 与 `/voices` 说明；`DESIGN.md` 增加「资源列表」一节
- [x] 4.2 `docs/engineering.md` 用骨架约定替换 `resource-*-columns` 约定，更新分页状态与底栏的说明；`docs/ui-ux-audit/README.md` 登记本次条目
- [x] 4.3 知识库：新增决定记录（统一骨架、分页形态、三项用户决定、被否决方案），更新索引与调研记录的状态

## 5. 原生窗口验收

- [ ] 5.1 macOS 真实窗口：四处列表的滚动、粘性表头、行内下载进度、整行点击与勾选、分页与视图切换；中英亮暗与 1024×680。按统一验收清单执行后勾选

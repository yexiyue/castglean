# Tasks

## 1. 规格与路由

- [x] 1.1 新增 `src/routes/import.tsx`：挂载时取走入口请求，无请求按新导入呈现；页面卸载清空入口请求。验证：直开 `/import` 显示空导入页，刷新不触发文件选择
- [x] 1.2 `src/lib/local-projects.tsx`：入口请求收敛为 `open`（只进入页面）与 `drop`（带书架松开的路径）两种，`setImportRequest` 导航 `/import` 并记录入口控件；验证：书架、引导、搜索、草案卡片、工程未找到页、章节标题菜单六个入口都只进入同一页面，不直接打开文件选择器
- [x] 1.3 `src/components/desktop-shell.tsx` 与 `src/lib/desktop-session.tsx`：移除全局导入弹窗；来源记录函数导出为 `navigationOrigin`，归还匹配按 `title` 优先于会变的生成 `id`。验证：从书架进入再后退，焦点回到「导入小说」；从章节标题菜单进入再后退，焦点回到章节标题
- [x] 1.4 `src/components/projects/structure-actions.tsx`、`project-workspace.tsx` 等入口：显式把触发控件交给导入页（macOS WebView 点击不一定聚焦按钮）。验证：e2e 断言 `document.activeElement`

## 2. 书架页头

- [x] 2.1 `src/routes/index.tsx`：页头右侧「搜索 + 导入小说」主按钮，删除网格第一格虚线卡，无工程时不渲染空网格，空态文案指向页头入口并提到拖放。验证：`desktop-polish`、`navigation-links`、`settings-guide`、`action-feedback` 相关断言
- [x] 2.2 `src/components/page-shell.tsx`：已打开工程切换按页显式开启，书架关闭。验证：书架页头无「已打开的工程」，工程未找到页保留

## 3. 导入页

- [x] 3.1 `novel-import-dialog.tsx` 改为导入页面并重命名：`PageShell` + 滚动内容列，保留导入会话、幂等命令、失败分类与恢复逻辑。验证：`import-preview`、`batch-import-recovery`、`book-management` 全部行为不变
- [x] 3.2 页头常驻「导入 N 个文件」（`form` 属性关联表单），没有待确认文件时不显示，进行中转圈并禁用；「返回章节」保留。验证：长列表滚动后直接提交；工程名称为空时焦点落到输入框
- [x] 3.3 拖放区两态（整块可点的大块 / 紧凑继续添加条）与拖入全窗口提示；`useDragImport` 不变。验证：在 `/import` 上拖入非 TXT 显示格式错误，拖入可读的 UTF-8 单文件直接导入
- [x] 3.4 文件列表改用官方 `Item`（新增 `ui/item.tsx`）：文件名、大小、状态、编码下拉、移除、失败说明与三列预览；文件级失败不在页面顶部重复。验证：`import-preview` 的位置与重叠断言；移除与改编码回归
- [x] 3.5 设置区：导入方式始终可见并带当前方式说明；工程名称在选到文件后才出现，并与之并排；追加时显示目标书名。验证：三种方式的说明文案与行为一致
- [x] 3.6 批量导入进行中用 `useBlocker` 阻止路由导航，成功跳转放行。验证：e2e 进行中点击侧栏目的地仍停留在导入页
- [x] 3.7 `i18n:extract` 并补齐英文（拖放区、方式说明、主操作计数、进行状态、目标书名、书架空态文案）

## 4. 测试

- [x] 4.1 迁移 e2e 定位器与流程（弹窗 → 页面，先进入页面再点「选择 TXT 文件」）：`e2e/workspace/import-drop`、`import-preview`、`batch-import-recovery`、`book-management`、`desktop-workflow`、`desktop-polish`、`navigation-links`、`action-feedback`，以及 `e2e/chapters/chapter-direct-editing`、`e2e/chapters/directory-inspectors`、`e2e/settings/settings-guide` 中经过导入入口的用例；书架不再有工程切换，`e2e/chapters/segment-route-recovery`、`e2e/workspace/unified-workspace` 改为从书架点击书籍卡片
- [x] 4.2 `/import` 纳入 `desktop-polish` 的全页面溢出巡检（该用例在本机基线即超时，见 validation）；新增 `e2e/workspace/import-page.spec.mjs` 覆盖：入口只进入页面、取消选择停留在页面、直开与刷新不重放、长列表从页头提交、工程内进入后退与焦点归还、拖放区两态、拖入提示与格式拒绝、进行中阻止离开、1024×680 下 8 种组合不溢出
- [x] 4.3 `pnpm lint`、`pnpm build`、`pnpm test`、目标 e2e 通过（`navigation-links`、`desktop-polish` 为基线存量失败，失败行已对照）

## 5. 文档

- [x] 5.1 README 路由与状态说明、`docs/ui-ux-audit/README.md` 的导入条目
- [x] 5.2 知识库：新增决定记录（弹窗改页面、入口只进入页面、拖放区实现取舍、书架页头），更新索引；`tauri-drag-drop-import` 教训补充「原生拖放下没有现成拖放组件」；`tailwind-variant-specificity` 教训标注 `cn` 0.5.1 已合并冲突类
- [x] 5.3 原生验收清单追加：真实文件选择器、真实拖放、焦点归还、进行中后退

## 6. 原生窗口验收

- [ ] 6.1 macOS 真实窗口：从书架与章节标题菜单进入导入页、选择/拖入多文件、编码切换、部分失败后返回章节、后退与焦点归还；中英亮暗与 1024×680。按统一验收清单执行后勾选

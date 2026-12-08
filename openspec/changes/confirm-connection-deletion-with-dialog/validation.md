# 删除确认与短暂提示验证

2026-12-08，本地开发验证。浏览器使用合成宿主，不代表真实 Tauri 窗口。

## 提交前复核

- 合成宿主扣住候选移除回执时，弹窗保持打开，两个按钮禁用，Escape 无效。读回失败时弹窗展示错误，重试读取确认移除后才显示提示，删除命令只执行一次。写入回执未知并停止核对时保留原恢复语义。
- 书架上删除中间一本书后聚焦下一本。删除末尾一本书后聚焦前一本的入口。章节标题菜单取消删除后聚焦章节标题按钮。连接删除和旧密钥清理回归同时通过。
- `desktop-polish` 按运行环境、语言与主题拆开后，交互用例和 128 组布局巡检均通过。

## 自动化

- `pnpm lint`、`pnpm exec tsc --noEmit`、`pnpm build` 通过。Biome 报告 14 条既有组件样式告警，不在本次改动的文件里。
- `pnpm test` 29 个文件 130 项通过。视觉边界检查覆盖新登记的 `src/components/ui/toast.tsx`（10 处转发属性）。`tests/unit/llm-settings.test.mjs` 断言详情里的「删除」是弹窗触发器，内联确认行不再出现；`tests/unit/destructive-confirmations.test.mjs` 断言两种弹窗包装层都挂独占快捷键作用域、删除小说走 AlertDialog、四处移除在成功分支发出提示、音色库不再留重复的读屏回执、提示视口名称可翻译。
- Lingui 提取后新增文案均有英文。「缺失 1」是 HEAD 里既有的 obsolete 条目（`{effectiveLabel} · 人工设置（分析为{0}）`），与本次无关。
- OpenSpec 严格校验通过。

## 浏览器

以下运行基于最终代码。

- `e2e/voices` 全目录，加 `candidate-mutation-recovery`、`character-design`、`casting-inline`、`llm-provider-diagnostics`：45 项通过。
- `book-management`、`desktop-updates`、`llm-form` 与 `e2e/controls`：16 项里 13 项通过，另有 3 项失败，逐项定性见下。
- `workspace-chrome`、`panel-toggle-motion`：3 项通过。
- `candidate-route-recovery`、`segment-route-recovery`、`binding-route-recovery`、`engine-storage-form`：4 项通过。

连接删除流程在 `llm-provider-diagnostics.spec.mjs`，覆盖：

- 点「删除」打开 `alertdialog`，标题点名连接，初始焦点在「取消」；Escape 关闭后焦点回到「删除」，返回列表后连接仍在。
- 合成宿主对 `llm_delete_connection` 返回 `busy`：弹窗保留并显示原因，连接不变；宿主恢复后原地重试。
- 合成宿主扣住回执：两个按钮禁用，Escape 不关闭弹窗；回执送达后弹窗关闭、卡片消失、焦点落在「添加连接」。
- 顶部出现写明连接名的提示；悬停展开后可用「关闭提示」关闭。Base UI 在提示未展开、关闭键未聚焦时对辅助技术隐藏该键，用例因此先悬停再点击。
- 旧密钥清理：合成宿主返回凭据不可用时提醒保留、页面说明原因、不出提示；成功后提醒消失并出现提示。

其余四处：

- 删除小说（`book-management.spec.mjs`）：`alertdialog` 写明书名，默认焦点在取消；弹窗打开期间按目录切换快捷键，目录面板不变，关闭后同一快捷键恢复生效；Escape 后焦点回到书架上的删除按钮；被任务阻止时弹窗保留并说明原因；成功后顶部提示写明书名，在书架删除时焦点落到下一本书。
- 库内音色（`voice-delete-focus.spec.mjs`、`audition-form.spec.mjs`）：删除后详情关闭、顶部提示写明音色名、焦点落在搜索框。
- 移除音色候选（`audition-form.spec.mjs`）：确认后卡片消失、顶部提示写明候选名，焦点落在卡片之后的第一个控件。移除未完成与恢复流程由 `candidate-mutation-recovery`、`audition-recovery` 覆盖，未受影响。
- 窗口关闭确认（三个 route-recovery spec）在新的独占快捷键作用域下照常工作。

截图与量测用仓库外的临时脚本，结果保存在本机 `/tmp/castglean-e2e/shots2/`：

- 书架中文亮色 1360×900、英文暗色 960×680 的删除确认弹窗：宽 381 px，位于视口内；默认焦点在取消。工作台内 1024×680 的被任务阻止态同样在视口内。
- 四处提示均在顶部居中，宽 384 px、上沿 16 px；720 宽下居中。视口名称随语言为「通知」与「Notifications」。
- 以上页面无横向溢出，无页面异常。
- 三条提示的堆叠（收起时最新一条在最前，较早两条各露出 12 px 并逐级缩小；悬停展开后按「上一条高度 + 12 px」向下排列；超长英文连接名在标题内换行）沿用首轮用临时夹具页量过的结果，核对后夹具页已删除。

## 失败定性

- `shortcut-help`（卡在设置页「快捷键」按钮）与 `theme-contrast`（`.dark` 多出 8 个 `--speaker-*` 变量）：两项都在本机基线失败清单里；`src/index.css` 本次没有改动，工作区相对 HEAD 也没有差异。
- `workspace-chrome` 一次因 `ERR_CONNECTION_REFUSED` 失败：当时复用的夹具服务器由并行会话启动，在运行中途被关闭。改用本次自己启动的服务器复跑，连同 `panel-toggle-motion` 3 项通过。
- 首轮运行中 `audition-form` 失败一次：提示节点带 `role="dialog"`，`getByRole("dialog", { name: "山风" })` 把标题含「山风」的提示一并匹配到。该查询改为精确匹配后通过。
- 首轮 `book-management` 的 chapters 模式失败一次：同文件里并行变更 `import-novel-as-page` 的在途改动引用了未导入的 `assert`，对方修正后同一批运行通过。
- `e2e/workspace/desktop-polish.spec.mjs`（全页面矩阵）首轮三次运行均未跑完，定性为与本次改动无关：它在本机基线失败清单里；一次运行走完 120 组中的 116 组，包括首次运行失败的那一组；最后一次运行停在首页「导入小说」按钮，而同一工作区当时有并行变更正在改首页与导入路由。本轮未再运行。工作区含并行在途改动，未用 stash 回基线对比。

## 未通过或未验证

- 任务 4.8 未执行：macOS 原生窗口下连接与小说的确认弹窗、库内音色删除的系统对话框、顶部提示相对交通灯标题栏区域的层叠，读屏对提示的播报，以及 Windows 和 Linux，留待统一原生验收。
- 浏览器回归无法验证真实读屏行为。Base UI 视口自带 `aria-live="polite"`，这里只核对了属性与名称。
- 在章节目录里删除小说会切回书架，切换后的焦点位置未单独核对。

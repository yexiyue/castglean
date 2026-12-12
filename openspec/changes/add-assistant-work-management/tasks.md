## 1. 实施与验收

- [x] 1.1 保存计划与投影子任务产物。
- [x] 1.2 展示会话活动并定位审批。
- [x] 1.3 由宿主持久化、调度可编辑消息队列。
- [x] 1.4 验证正常入口、恢复与并发边界。


## 2. 验证记录

- Rust 宿主全量测试通过 575 项，15 项按仓库配置跳过。真实 SQLite 覆盖计划持久化、队列重开、冲突修改、两个调度者竞争同一队首、失败暂停、审批阻塞和恢复。Rig 测试通过本地模型协议桩实际调用 `update_plan`。[计划测试](../../../src-tauri/src/ai/plan.rs) · [队列测试](../../../src-tauri/src/ai/queue.rs)
- 工程页的 Chromium 和 WebKit 各通过 5 个工作管理用例，覆盖中英文、明暗主题、390 像素窄窗、打开子任务对应的章节版本、回到原问题或审批，以及队列接续时保留草稿。[页面回归](../../../e2e/workspace/assistant-work.spec.mjs)
- 桌面系统 WKWebView 延迟重连的采样和测试条件记录在[宿主接续与阅读位置](../../../docs/knowledge/lessons/ag-ui-runtime-restore.md#稍后发送与宿主接续)。Chromium 会话恢复与输入区的 55 个既有用例通过，前端 144 项单测通过。本轮页面验收使用合成 IPC 和公开样本。
- macOS 真实 Tauri 开发窗口与 GLM-5.3-Flash 已完成 Todo、两项并行子任务、运行中补充、跨章节产物导航和队列自动接续验收。最终两次宿主重连连续采样 373 帧，已有正文位置、滚动、展开状态、焦点与草稿保持。Chromium 和 WebKit 另通过 16 项相关回归；完整输入区与工作管理两组 Chromium 用例 36 项通过，AI 单测 30 项通过，TypeScript 检查通过。[实测条件与首轮问题](../../../docs/knowledge/lessons/ag-ui-runtime-restore.md#真实桌面连模型验收)

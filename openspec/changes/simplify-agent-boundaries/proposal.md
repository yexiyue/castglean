## Why

工程助手已是工作台唯一会话入口，但消息、压缩、受理恢复仍各自选择命令和管理回执。每次发送还会复制并传回整页历史。宿主重复加载会话与运行，ECS 入口复制请求字段，流订阅共用一把跨查询的锁。

## What Changes

- 桌面工作台统一通过 `agent_start` 发起请求。移除无界面调用方的 `chapter_analysis_start` 和相应生成绑定。移除章节会话与独立讨论。快捷操作、工具和连播通过同一分析任务服务受理。
- 限定 AG-UI 上行内容，共用受理与查单逻辑。分页和重连保持已有消息身份。
- 由任务分派一次装载执行上下文，按用途配置 Rig 会话。按会话隔离事件投递，未订阅时不构造页面。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `project-assistant` 明确工程助手和分析任务的所有权、重放与批量执行。
- `ai-task-sessions` 明确桌面发送边界和会话间投递隔离。
- `chapter-attribution-analysis` 规定分析任务的所有者、阶段回执和恢复约束。
- `rig-subagent-collaboration` 区分已知章节列表和需要独立判断的委派。

## Impact

涉及前端会话适配、生成绑定和 Rust 宿主。新增持久分析任务，旧章节会话不再进入调度，不删除用户工程。保留模型选择和全局执行名额。会话和进度投影随宿主更新，前后端需一起构建。

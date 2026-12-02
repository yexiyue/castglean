# Proposal

## Why

工程助手已经自行承担模型轮次、工具分派、会话恢复和上下文压缩。将这些通用能力交给 Rig 的 ECS 运行时，可在同一体系中支持独立子任务和章节流水线。

## What Changes

- 以 `rig-ecs` 和官方插件替换工程助手及专业任务的自研执行循环。
- 工程助手直接注册分章、归属、选角和收听工具，结果回到同一 Rig 对话。
- CastGlean 在自己的 SQLite 中提供会话存储，经现有 Tauri IPC 向前端输出 AG-UI。
- 父助手可将独立任务派给同构子 agent。连续收听由宿主按章准备归属并和音频合成重叠。
- **BREAKING** 使用新助手存储版本。旧会话、任务和检查点不导入。删除被替代的代码、测试夹具和数据库兼容路径。

## Capabilities

### New Capabilities

### Modified Capabilities

- `project-assistant`：定义子任务派发、结果汇总及统一执行。
- `ai-task-sessions`：定义新会话持久化、隔离和旧数据边界。
- `continuous-chapter-listening`：定义有界预分析、身份连续性及顺序播放。

## Impact

Rust 宿主的 AI 执行、SQLite 会话、工作区助手与连播任务。章节、人工修订、音色和音频仍通过各领域接口管理。

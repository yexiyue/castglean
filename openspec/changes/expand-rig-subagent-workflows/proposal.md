# Proposal

## Why

工程助手的子 agent 可并行读工程，但现有工具权限、单章归属输入和运行入口限制了连续协作及跨章制作。需要用 Rig 原生通信建立可复用的任务上下文，并让宿主对独立章节的分析分别受理和结算。

## What Changes

- 开放 `message`、同级通信、递归委派、子任务工具选择及已配置模型与推理档位。
- 提供子任务定向消息、停止、运行中补充指令，以及已有会话的分叉入口。
- 允许独立章节归属分派给子 agent，并将每轮子任务数和同时进行的模型请求分别提高到 8 与 4。
- 继续由宿主验证项目、来源、人工保护和不同章节结果的采用条件。

## Capabilities

### New Capabilities

- `rig-subagent-collaboration`：工程助手的子任务派发、通信、操作和并行章节分析。

### Modified Capabilities

- `ai-task-sessions`：从确定的历史位置分叉工程助手会话。

## Impact

影响 Rig ECS 运行期、Tauri 命令、AG-UI 子任务投影、章节归属的工具受理及 SQLite 会话日志。

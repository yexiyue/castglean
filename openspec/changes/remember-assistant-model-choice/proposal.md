## Why

首次保存模型后助手仍可能没有默认值。未发送的模型选择只留在页面，重启后按创建时间取首条还会进入不同会话。

## What Changes

首次保存唯一模型时自动设为默认，多模型首次主动选择补空。按工程记住最后会话及草稿选择，现有会话独立持久化下一轮模型和思考档位。删除默认模型后要求主动补选。

## Capabilities

### New Capabilities

- `assistant-model-preferences`：默认初始化、显式选择、会话恢复和失效处理。

### Modified Capabilities

保留已受理运行的冻结配置以及连接变更确认。

## Impact

涉及 LLM 配置、SQLite、助手 IPC、会话恢复、连接设置及前后端回归。仅处理文本模型。

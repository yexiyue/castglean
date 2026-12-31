## Why

推荐结果被保存为固定地址，另一个开关又能让指定地址访问其他平台。首启跳过后仍显示草稿，用户无法据此判断下一次下载会访问哪里。

## What Changes

- **BREAKING** 将地址与平台开关替换成四选一的下载策略。探测结果只在本次检查或本次任务中使用。
- 首启和存储管理共享编辑器。首启继续时统一保存，跳过丢弃修改，失败后可返回检查。

## Capabilities

### New Capabilities

### Modified Capabilities

- `native-model-preparation` 统一探测、下载授权及一次性回退。
- `first-run-onboarding` 统一首启与存储的选择及提交语义。

## Impact

涉及引擎设置 JSON、Tauri 命令、模型任务和 React 页面。沿用现有 TaleChime 与 hf-hub-multi，不增加服务或发布步骤。

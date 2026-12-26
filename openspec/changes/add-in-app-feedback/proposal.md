## Why

用户遇到制作或播放问题时，需要私下反馈、补充细节并看到开发者回复。单向问卷无法在原设备继续对话。

## What Changes

- 在首页、工程和设置的共享侧栏底部提供反馈入口与未读提示。
- 使用 PostHog Support 的匿名会话，支持新建、历史、追问、回复和本机断开。
- 移除未发布的单向问卷实现。关于页保留 GitHub Issues 作为公开渠道。

## Capabilities

### New Capabilities

- `desktop-feedback`：桌面匿名反馈与双向工单。

### Modified Capabilities

无。

## Impact

涉及共享侧栏、桌面会话、发行配置与 PostHog Support。工程和宿主数据格式不变，不引入登录或后台管理凭据。

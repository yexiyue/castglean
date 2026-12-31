## Why

用户排查设备检测等问题时需要从剪贴板提交截图。现有自定义会话只有纯文本。内部工单 #4 已确认匿名上传与后台原图查看可用。

## What Changes

- 在反馈和追问共用的编辑区增加粘贴、选择、拖入、预览和移除，允许只发图片。
- 对话内支持查看及放大客服发送的可信图片。
- 沿用会话隔离、手动发送、失败保稿和不自动重试。已发送的图片保存在本机应用缓存中，支持历史回看和主动清理。

## Capabilities

### New Capabilities

- `desktop-feedback`: 在待归档的 add-in-app-feedback 基础上补充图片消息。

### Modified Capabilities

- `native-model-preparation`: 扩展现有应用缓存清理范围。

## Impact

反馈 UI、会话草稿、Widget 请求以及原生拖放的一次性读取。无数据库迁移，不改变自动分析配置。

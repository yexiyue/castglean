## Why

音色包导出将反馈放在列表上方，触发按钮变灰并随任务卡插入而位移。用户需要在原操作位置看到打包、保存及结果。

## What Changes

- 单个和批量导出在各自按钮原位显示进度环和阶段。
- 活动任务支持取消，失败或取消后可用原选择重试，成功后可在文件夹中定位。
- 离开触发位置后，通过现有任务快照查看状态和结果。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `voice-library-transfer-ui`：单包导出原位反馈、重试及成品定位。

## Impact

涉及音色库导出控件、任务关联与宿主文件定位命令。

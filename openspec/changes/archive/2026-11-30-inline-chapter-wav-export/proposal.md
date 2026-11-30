## Why

章节 WAV 导出开始后，进度与取消出现在播放栏之外，完成后的文件也缺少持续可达的定位入口。长片段按整段报告进度时，写入过程很容易看起来停滞。

## What Changes

- 在播放栏导出图标原位呈现进度和取消，完成后可定位文件或再次导出。
- 保留宿主的原子写入和导出资格校验，取消或失败后可重新选择保存位置。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `chapter-production-workspace`：章节 WAV 的原位导出反馈和结果操作。

## Impact

涉及章节播放栏、导出任务读取和宿主文件定位命令。

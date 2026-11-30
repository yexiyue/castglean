## Why

新建会话的欢迎区混入工程级生成记录，多个同章结果外观相同。正文顶端的通用错误提示混用多条操作路径，无法定位失败的对象或恢复入口。

## What Changes

- 工程助手仅显示当前会话的信息。章节生成进度和结果分别由播放栏与章节版本历史承载。
- 章节工作台在对应操作区域显示具体的读取或定位失败。显式重试仅重新读取该操作的原目标。

## Capabilities

### Modified Capabilities

- `assistant-interactions`
- `chapter-production-workspace`

## Impact

涉及助手消息布局、章节工作台的错误反馈和浏览器回归。工程音频记录与持久化结构保持原样。

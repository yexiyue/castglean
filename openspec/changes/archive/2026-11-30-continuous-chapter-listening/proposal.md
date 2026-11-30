## Why

用户希望从当前章一次选择连续几章，首段即听，随后章节在后台生成。助手的自然语言估算无法担当批次进度。

## What Changes

增加按书提交与恢复的章节批次、逐章结果和章末接播。工作台与助手共用同一个宿主入口。单章引擎仍顺序合成。

## Capabilities

### New Capabilities
- `continuous-chapter-listening`：连续范围、后台生产、精确计数及播放。

### Modified Capabilities

## Impact

涉及 SQLite、章节制作、工作台播放会话、按书收听位置。为 #4 和 #7 提供基础。

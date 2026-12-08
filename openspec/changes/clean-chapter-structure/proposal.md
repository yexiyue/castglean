## Why

多文件小说的广告前缀和只有重复标题的空章会进入本地目录和朗读。导入文件的切点也不应决定目录分组。

## What Changes

- 「检查分章」增加本地清洗检查、逐项选择、确认排除和恢复。有正文的重号提供定位提示。
- 目录默认跨 TXT 连续显示，可选择按章号区间折叠分组。默认每组 100 章，章数可编辑。

## Capabilities

### Modified Capabilities

- `novel-chapter-import`：原文分区允许已确认排除的完整章节范围。
- `project-assistant`：检查分章提供本地清洗审阅。
- `chapter-directory-navigation`：跨文件连续目录及可配置的章号分组。

## Impact

本地工程结构与 IPC、分章候选与应用、阅读和制作可见章节、章节目录控制与浏览器验收。

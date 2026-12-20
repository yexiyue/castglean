# Proposal

## Why

中文角色常被分到 Kokoro 或 MOSS，Qwen 1.7B CustomVoice 缺少选角标签与同条件听感证据。用户即使自行导入参考音色，当前章节预检也会拒绝库音色，首次多角色朗读仍需要大量手工准备。

## What Changes

- 用相同对白比较预置与克隆组合，补齐 Qwen 标签，提供音质优先、均衡、速度优先，保留人工顺序与既有选择。
- 完成 32 个中文位置的候选，按制作人确认的盲听结果分批发行。首批准备 22 声，其余 10 个位置保留空缺。建立来源授权、设计、盲听、打包、发布和撤回流程。
- 通过 Hugging Face 分发固定版本的目录、试听和单声包，在音色中心支持单个或整组下载，复用同一个 .voice v3 导入器。
- 让 AI 建议、自动配音和章节合成共同识别可用的声音。用户一次确认缺失资源后即可继续，已安装的声音可离线使用。

## Capabilities

### New Capabilities

- `official-voice-packs` 管理官方音色的生产、质量、发布、校验和版本生命周期。

### Modified Capabilities

- `voice-library-transfer-ui` 提供官方目录、试听、按需安装和结果反馈。
- `native-model-preparation` 按偏好和实测证据推荐可执行的模型组合。
- `character-voice-binding` 扩展角色匹配、资源准备和本地自动选角。
- `chapter-audio` 允许兼容的库音色进入生成计划并确保试听与制作一致。

## Impact

涉及 CastGlean 宿主、音色中心、朗读设置、角色与章节流程、TaleChime 克隆适配及独立发布工具。复用现有资产和绑定身份，新增目录与本机安装映射。首期不开放社区上传，不自动发布素材，不修改历史录音。

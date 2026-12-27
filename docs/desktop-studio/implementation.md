# 桌面实现与验收索引

从[根 README](../../README.md) 开始使用织声。这里按实际工作查找实现和验证证据。某个版本是否包含一项功能，请以[公开发行记录](https://github.com/yexiyue/taletwill/releases)为准。

## 书架、制作与收听

| 要查的行为 | 设计或实现 | 验证 |
| --- | --- | --- |
| 拖入 TXT、选择编码、追加来源与分章 | [导入页](../knowledge/decisions/import-as-page.md)、[不可变来源](../data-format.md#本地工程与来源) | [分章](chapter-splitting-validation.md)、[本地存储](../knowledge/lessons/local-storage-windows-validation.md) |
| 标注说话人、处理群体台词、保留人工修正 | [归属分析](../data-format.md#章节归属分析2026-11-08) | [章节分析](chapter-analysis-validation.md)、[群体台词](../../openspec/changes/archive/2026-12-07-add-group-speaker-attribution/validation.md) |
| 比较声音、绑定角色和旁白 | [自动选声](../knowledge/decisions/automatic-voice-casting.md)、[全书旁白](../knowledge/decisions/voice-and-desktop-release.md) | [声音绑定](voice-binding-acceptance-2026-11-10.md)、[同段试听](../../openspec/changes/anchor-voice-auditions-to-paragraphs/validation.md) |
| 按章合成、重录、版本采用与 WAV 导出 | [章节音频](../data-format.md#章节音频)、[断句与漏读](../knowledge/decisions/narration-boundaries.md) | [引擎与设备](chapter-audio-validation.md)、[单章重录](../../openspec/changes/add-chapter-audio-redo-and-adoption/validation.md) |
| 目录切章、连播、睡眠定时与恢复 | [播放栏与队列](../knowledge/decisions/playback-bar-zones.md) | [连续收听](../../openspec/changes/archive/2026-11-30-continuous-chapter-listening/validation.md)、[个人收听任务](../../openspec/changes/manage-personal-listening/tasks.md) |
| 通过助手分章、分析、选角和收听 | [助手与章节任务](../knowledge/decisions/assistant-chapter-jobs.md) | [工程助手](project-assistant-validation.md)、[选角试听](../../openspec/changes/streamline-assistant-auditions/validation.md) |

## 音色与模型

- **官方音色。** 在音色中心下载，也可多选原始 `.voice` 文件离线安装。试听样音、音色包和合成模型分别准备。[首批音色与许可](../../openspec/changes/add-official-voice-packs/first-edition.md)和[模型适配实验](../../openspec/changes/add-official-voice-packs/routing-validation.md)列出了试听范围。
- **个人音色。** 录制自己的声音或导入获授权的录音，核对片段和转写后保存。更换同一音色的默认参考不会改写旧绑定和录音。[克隆工作台进度](../../openspec/changes/build-voice-cloning-studio/implementation.md)、[采集与剪辑](../knowledge/lessons/voice-clone-capture.md)和[音色中心验收](voice-center-validation.md)分别记录开发状态、失败处理和平台实测。
- **朗读模型。** [推荐顺序](../knowledge/decisions/speech-model-order.md)、[资源下载](download-task-design.md)、[共享缓存与删除](../knowledge/decisions/hub-cache-separation.md)分别说明模型选择、恢复和清理。实际支持范围看[模型准备验证](model-progress-validation.md)和[章节音频实测](chapter-audio-validation.md)。
- **朗读语气。** [本地情绪分类](../../crates/emotion/README.md)和[语气应用](../../openspec/changes/apply-local-narration-style/validation.md)区分模型推理、保存的标注和最后生成的声音。

## 开发与发行

- [工程约定](../engineering.md)列出本地命令和测试分层。浏览器示例和合成数据能验证界面交互。原生录音、模型听感、系统安装与升级需查对应设备的记录。
- [桌面技术选型](technology-choice.md)说明界面与宿主的分工。[数据格式](../data-format.md)、[知识库](../knowledge/README.md)和[工作台路线图](execution-and-roadmap.md)分别记录持久化、技术决策和未交付的工作。
- [发行验证](../../openspec/changes/release-desktop-app/validation.md)区分系统签名、应用更新签名和真实升级。[更名与本机数据](../knowledge/decisions/taletwill.md)说明停止旧版更新、保留工程和凭据的范围。
- [收听统计](../knowledge/decisions/listening-analytics.md)、[匿名反馈](../../openspec/changes/add-in-app-feedback/validation.md)和[运营配置](../posthog-release.md)说明采集开关、主动提交与验收范围。启动前设置 `TALETWILL_TELEMETRY_DISABLED=1` 可禁用桌面上报。

## 历史记录

2026-12-27 之前逐次写入根 README 的[功能与调试细节](https://github.com/yexiyue/taletwill/blob/c139c550b0465ae91404a06c0a495297c4541899/README.md#功能概览)、[界面预览](https://github.com/yexiyue/taletwill/blob/c139c550b0465ae91404a06c0a495297c4541899/README.md#界面预览)和[历次验收清单](https://github.com/yexiyue/taletwill/blob/c139c550b0465ae91404a06c0a495297c4541899/README.md#路线图)固定在原提交。历史条目中的平台证书要求已由[现行发行规格](../../openspec/changes/release-desktop-app/specs/desktop-distribution/spec.md)替代。

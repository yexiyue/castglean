# 本地模型资源与推理职责

2026-12-26，macOS，CastGlean 9be6b553 与 TaleChime 5a5e8c4 之后的工作区。最初审查发现三条路径已经共用 Hub 缓存与下载实现，但音色设计由工作室单独确认，分析适配器各自解析快照，宿主还复制了 Qwen 清单。下述实现替代原先只合并向导的方案。

```mermaid
flowchart TD
  Setup[引导、模型中心、工作室] --> Catalog[CastGlean 资源目录与准备任务]
  Catalog --> Speech[TaleChime 合成后端]
  Catalog --> Analysis[情绪、转写、声线适配器]
  Catalog --> Designer[TaleChime 设计计划]
  Analysis --> Manifest[TaleChime 固定清单]
  Speech --> DL[TaleChime Downloads]
  Manifest --> DL
  Designer --> DL
  DL --> Hub[共享 Hub 缓存]
  Setup --> LLM[在线 LLM 连接]
```

- [资源目录](../../../src-tauri/src/engine/catalog.rs)按用途展示五组条目。朗读和选角的合成路由只读取语音模型。React 负责交互与展示，工作室负责生成、试听和候选管理。
- [准备计划](../../../src-tauri/src/engine/preparation.rs)统一确认来源、路径、目标和缺失集。引擎通过 ResourcePlan 仅下载本次盘点缺失的文件。确认后文件再次变化时，新增缺口留待下次确认。完全复用权重的 VoxCPM、OmniVoice 设计入口与对应合成模型共用任务、事件序号和暂停恢复记录。MOSS 仅共享部分文件，分别确认。条目数不能换算为独立下载份数。
- 引擎维护固定清单的路径检查、完整性校验与下载。情绪、声线分类规则及特征比较留在应用。[转写适配器](../../../src-tauri/src/engine/asr.rs)解码 WAV，宿主调度可复用的 Qwen 会话，切换设置或其他重型推理时释放空闲权重。章节执行、工程恢复、角色绑定和人工修订继续由宿主负责。
- 验证包括共享任务与通知单测、浏览器模拟宿主回归和真实缓存离线 ASR 复用测试。未验证公网下载中断、跨进程竞争、识别准确率或内存峰值。

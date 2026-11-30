## Context

章节引擎全局只接纳一个活跃音频任务。播放器已有章内连续片段与缺口续播。听书入口 #7 和小窗 #4 后续可消费同一个播放会话。

## Decisions

- Rust 根据书内目录计算范围，保存每个章节的来源、状态和音频任务引用。执行器顺序推进，持久化成功后发布快照。完成、失败和重试针对指定章节；首段可听与整章就绪独立。
- 播放栏左侧章名与就绪数共用一个入口。浮层用章节 ID 将制作状态与目录对齐，播放列表直接显示章节，浮层按需显示就绪数，书名由工作台顶部承载，当前章用图标与字重标出。全书就绪时收起逐行结果。制作参数留在音频设置与版本详情。数字输入指定连续制作章数，点行只切换收听。工作台和助手读取同一份宿主快照。总量未知时只显示当前阶段。模型选择意图，业务计数由宿主计算。AWS 对 Map Run 按项目执行状态统计，[官方 API](https://docs.aws.amazon.com/step-functions/latest/apireference/API_MapRunItemCounts.html)。W3C 对未知进度建议省略当前数值，[ARIA 指南](https://www.w3.org/WAI/ARIA/apg/practices/range-related-properties/)。
- graph-flow 的 FlowRunner 按步骤保存会话，适合需要动态分支的编排。本次采用固定顺序，直接读取 SQLite 和章节作业回执。预先定义步骤也符合 Anthropic 对工作流的分类。[Building effective agents](https://www.anthropic.com/research/building-effective-agents)。历史的检查点与副作用边界见[分章验收](../../../../docs/desktop-studio/chapter-splitting-validation.md)。[graph-flow 文档](https://docs.rs/graph-flow/latest/graph_flow/)
- 生成快照只说明有哪些音频可以读。主窗口共享播放器持有当前播放意图，决定何时接播。普通播放按书籍偏好衔接相邻成品，片段试听和版本预览保留指定范围。

## Risks / Trade-offs

生成慢于收听时会等待。重启恢复由用户触发。已生成片段按引擎现有来源和版本校验复用。

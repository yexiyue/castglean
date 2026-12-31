# 文档导航

更新：2026-11-09。文档只描述当前产品、设计、评测和后续研究；退役实现与归档材料已清理。

## 从这里开始

| 入口 | 用途 |
| --- | --- |
| [桌面工作台企划](desktop-studio/README.md) | 当前产品定位、范围、交互与阶段验收 |
| [实现与验收索引](desktop-studio/implementation.md) | 从具体操作查找实现、平台实测和历史记录 |
| [桌面技术选型](desktop-studio/technology-choice.md) | Tauri 2 已定；分层边界、流畅性约束与组件未决项 |
| [桌面 UI 与交互问题清单](ui-ux-audit/README.md) | 已发现问题、证据、优先级建议及待验证边界 |
| [执行与路线图](desktop-studio/execution-and-roadmap.md) | 现行阶段验收与待决策项 |
| [工程说明](engineering.md) | 新仓库的目录、模块与测试约定、本地开发命令 |
| [项目知识库](knowledge/README.md) | 开发中的阶段规划、技术决策和踩坑记录；验证后逐步提炼现行规范 |
| [数据格式](data-format.md) | 当前工程、来源、标注、AI任务与资源格式 |
| [标注政策](annotation-policy.md) | 人物归属标注与评测的判定政策 |
| [品牌规范](brand.md) | 品牌口径与资产指引 |

## 研究调研

- [相关先例调研](research/related-work.md)：小说角色分析与多角色听书的开源与学术先例。
- [有声漫画调研](research/audio-comics.md)：漫画转多角色配音收听的需求、供给与管线成熟度快照，未排期。
- [桌面漫画阅读生态调研](research/desktop-comic-readers.md)：桌面端开源漫画软件稀少的成因与伴读播放器的边界，未排期。
- [漫画伴读的视觉模型调研](research/manga-vision-models.md)：2026-12 的视觉模型盘点——视觉已并入各家主力模型，文本识别可用、说话人归属仍是瓶颈（本机开源约 72%、云端 Flash 档 87%、旗舰 92%），附定价与 spike 建议，未实测、未排期。
- [漫画伴读的同类开源项目与市场前景](research/manga-companion-oss-and-market.md)：2026-12 盘点约 25 个同类开源项目（无一成型）、三个独立商业竞品与漫剧市场数据（2026 年 400 亿元、红果免费漫剧月活近 4000 万）；判断为「需求在爆发但爆发的是内容，个人伴读工具是小众利基，作为 TaleTwill 延伸功能值得做」，未排期。
- [小模型训练规划](research/training-plan.md)：本地小模型承接部分分析任务的长期计划，未实现。
- [AG-UI 协议调研与 agent 线接入方案](research/ag-ui-adoption.md)：agent 线（Stitchwork/rig）与 CastGlean 桌面前后端切换 AG-UI + assistant-ui 的调研与方案，含 Rust types-only 选型；桌面已切换，验收进度见 OpenSpec。
- [选角试听预览与审批闸门](research/casting-preview-approval.md)：选角子代理试听生成工具、HITL 审批模式调研与已拍板方案（审批处挂起等待），未实现。
- [Agent 状态供给方案](research/agent-state-provision.md)：尾部状态块等五种主流模式调研与已拍板混合方案（受理快照+尾部状态块+按需工具+UI 投影，投影层实现不落事实），未实现。
- [资源列表的排版、表格与分页](research/resource-list-layout-and-pagination.md)：模型中心与音色中心四处列表的现状审计、shadcn 官方可复用件、主流设计系统与同类产品的做法，以及统一方案；方案已实现，取舍见[决定记录](knowledge/decisions/resource-list-layout.md)，macOS 原生窗口未验。
- [本机语音模型推荐与自动选择顺序](research/tts-model-recommendation-and-priority.md)：模型中心页顶推荐面板的现状审计、宿主推荐与路由的事实、设计规范与产品先例、拖拽排序组件选型和候选方案。调研后用户拍板「行内标记 + 设置「朗读」分区」「拖拽或上移下移，可恢复」，已于同日实现，见[决定记录](knowledge/decisions/speech-model-order.md)。

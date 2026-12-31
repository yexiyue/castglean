# 模型下载进度与选择器排查清单

2026-12-31 · TaleTwill 桌面开发版 · macOS

用户在「朗读设置」看到同一笔下载同时显示环形和条形进度，固定的三种策略也没有说明本地模型能否使用。排查范围覆盖应用内展示模型状态、选择模型和触发准备的界面。

[模型资源订阅](../../../src/hooks/use-model-resources.ts)提供最新状态。[状态文案与进度](../../../src/lib/models.ts)区分未下载、部分就绪、连接、下载、暂停、中断、校验、失败与就绪。只有可用的宿主计数才换算百分比。读不到清单时不推断用户未下载。一个操作区只显示一份进度，展开的详情可以提供额外诊断。

2026-12-31，五秒无新逻辑量只撤回速率和剩余时间。重建期间继续显示下载中，只有主动暂停变灰。校验中使用独立的校验量，盘点通过前不显示就绪。见[误报复核](../lessons/download-progress-stall.md)。

## 已处理的入口

| 入口 | 问题与处理 |
| --- | --- |
| [朗读语气](../../../src/components/settings/style-analysis-settings.tsx) | 去掉重复进度和固定的三项策略。未就绪时可用 LLM 或暂不分析，就绪后可用本地或 LLM。自动切换单独勾选，下载和移除都不改写偏好。 |
| [首次设置](../../../src/components/onboarding/setup-wizard.tsx) | 准备中的资源曾被归为尚未下载。模型行共用一份进度，最后一步分别列出已就绪数量和仍待处理的模型。 |
| [朗读顺序](../../../src/components/settings/speech-model-order.tsx)与[开听准备](../../../src/components/projects/prepare-listening.tsx) | 仅缺失时显示需下载的体积。有任务时展示当前阶段，避免继续引用推荐时的下载量。 |
| [参考音频转写](../../../src/components/settings/transcription-settings.tsx) | 零个就绪时可分别准备，一个就绪时直接显示名称和已下载，两个就绪时才提供偏好选择。保留已有逐字稿。 |
| [预置音色试听](../../../src/components/voices/voice-library.tsx)与[克隆试听](../../../src/components/voices/audition-panel.tsx) | 预置详情去掉重复进度。模型选择展示状态与设备，没有可用设备时禁用选择并避免引导下载。 |
| [项目绑定](../../../src/components/projects/clone-model-select.tsx)与[选角准备](../../../src/components/casting/prepare-resources.tsx) | 选择项显示资源阶段，区分已有模型和仍需获取的音色，下载后仍需手动采用。 |
| [文字设计](../../../src/components/voices/voice-design-page.tsx)与[角色设计](../../../src/components/casting/design-form.tsx) | 优先选择已就绪且有可用设备的引擎。保留明确选择，设备或模型不可用时不静默替换。 |
| [听声克隆](../../../src/components/voices/listen-studio.tsx)与[采集小窗](../../../src/components/voices/listen/resources.tsx) | 展示已有任务，避免进度藏在未展开的选项里。小窗共用进度换算，暂停后保留计数和继续入口。 |
| [录音特征](../../../src/components/voices/clone-description.tsx)与[音色库批量分析](../../../src/components/voices/voice-library-panel.tsx) | 分开列出性别和听感年龄模型。新增可用模型时重新测量当前录音，保留手填描述。批量分析缺一项直接跳转，缺多项可展开选择。 |
| [书籍朗读](../../../src/components/projects/chapter-audio-settings.tsx)与[模型中心](../../../src/components/models/model-center.tsx) | 单音色旁白明确说明本地模型可用性和原声回退。模型详情统一设置入口名称，中断时只展示一处恢复提示。 |

## 验证边界

[设置回归](../../../e2e/settings/speech-settings.spec.mjs)覆盖估计过期、未知总量、暂停和就绪后的偏好；[转写](../../../e2e/settings/transcription-models.spec.mjs)、[克隆](../../../e2e/voices/clone-studio.spec.mjs)、[批量分析](../../../e2e/voices/voice-analysis.spec.mjs)和[小窗](../../../e2e/voices/listen-window.spec.mjs)使用测试宿主模拟资源事件。检查真实桌面窗口是否正常显示，不在用户工程中触发下载、删除、分析、录音或在线调用。真实断网续传和设备采集仍需单独验收。

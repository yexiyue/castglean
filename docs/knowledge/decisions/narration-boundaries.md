# 中文章节断句、漏读和声音连续性

2026-12-26，CastGlean 桌面宿主与 TaleChime 本地源码，Apple Silicon。

## D 版连续朗读

2026-12-26，替代将 B 版每一候选切点都作为独立请求的做法。旧 Qwen 普通入口对 180 个 UTF-8 字节重新断句，78 字长句仍会分成两次生成。现由宿主在同一归属范围内规划，新中文单元经 SDK 的 `synthesize_unit_with_options` 一次生成。普通播放与音色试听保留原生分段。Qwen 和 VoxCPM 的宿主预算为 96 字，Nano 取 62 字并额外校验 75 token。该预算用于中文小说，无法保证所有语速下均能在模型帧数内完成。超限、推理或校验失败时保留失败单元，不写入残缺音频。

2026-12-26 复审。旧版用最大重叠套用语气，可能把引号内的指令带到外侧。现在[合成单元规划](../../../src-tauri/src/chapter_audio/plan/units.rs)先按归属和手工语气的 UTF-8 起止位置分区，嵌套时使用较窄的标注，再独立断句。超过建议长度且不可拆的中文片段仍提交完整单元，不能通过普通合成绕过安全上限。[模型策略](../../../src-tauri/src/engine/narration.rs)决定建议长度、采样与合成模式。PCM 收集只限制内存与时长。试听共用章节的声音参数，保留引擎原生断句。

[静音处理](../../../src-tauri/src/chapter_audio/pauses.rs)在整段生成成功后运行。10 毫秒窗口内所有声道均低于 −52 dBFS 才视为安静。超过 480 毫秒保留 440 毫秒，超过 1.5 秒保留 660 毫秒，剪口交叠 5 毫秒并检查峰值。单元开头和结尾保持原样。Apple Silicon 下用 D 实验的 24 kHz 单声道原始音频复核，Rust 与原 Python 输出逐字节一致。该证据只验证静音算法。

### 其他后端的限制

2026-12-26 扩展中文章节。Kokoro 1.1-zh-g2pw、MOSS Realtime 1.7B、OmniVoice 0.6B 规划上限 76 字，IndexTTS 2.5 和 CosyVoice3 0.5B 上限 68 字。后两者必须选择参考音色。模型内部的文本规范化、音素、token 和时长限制仍生效。回读重试沿用整段。Windows Kokoro 私有协议升级至 v2，宿主和 worker 需要配套构建。验证范围见[记录](../../../openspec/changes/stabilize-chapter-narration/validation.md)。

## B 版候选规则与先前试听

《故乡》正常标点对照中，Nano 在接近百字的一次请求里跳过完整分句。统一强制短句又会增加语调重置。根据试听反馈，采用 B 版纯规则优化，取代实验期的 44/68 字模型分档与预测重排逗号。相同的 249 字输入去掉段落换行后，实际 Rust 规划和 B 版逐段一致，长度为 13、33、45、16、30、19、35、39、19。

[规划器](../../../src-tauri/src/chapter_audio/plan/segmentation.rs)在归属范围内保留句末和闭引号，中文完整句 45 字以内保留。更长时综合目标 34 字、低于 12 字和超过 45 字的代价选择标点。当时的策略（已由 2026-12-31 的设置取代）是连续超过 55 字缺少中文逗号、冒号或分号才考虑 [Baker](../../../src-tauri/src/prosody.rs) 的句内韵律。普通段落不加载模型。英文词、数字及其连接符优先保持完整。没有推理结果也能生成，原文与字节范围不被改写。

### 统一模型中心

2026-12-26，WeTTS Baker 已改由模型中心的分析模型列表管理。旧实验脚本已删除，旧目录不再读取，不迁移或删除用户文件。用户确认下载后，共享 Hub 缓存按[固定清单](../../../src-tauri/src/prosody.rs)校验权重、词表与许可证，共 430,644,758 字节。CPU 推理沿用本地 ONNX Runtime，章节规划只读缓存，未准备、已移除或加载失败时采用规则。该条目不参与音色选择。

许可依据为 WeNet 在 ModelScope 发布的[预训练模型数据集](https://modelscope.cn/datasets/wenet/wetts_pretrained_models)的 Apache License 2.0 声明，已核对[文件清单](https://modelscope.cn/api/v1/datasets/wenet/wetts_pretrained_models/repo/tree?Revision=master&Root=/)中的 Baker 归档摘要。仅提取未修改的 final.onnx 与 vocab.txt，附许可证与[来源记录](https://huggingface.co/yexiyue/talechime-resources/blob/d3dceb19e6cc05db73624ff4c12c7a76469fac7a/wetts/baker-bert/README.md)。不涉及原始训练语料或其他组件。

## 回读与音色

Nano 中文章节已有 SenseVoice 和 Qwen3-ASR 两组完整缓存时，按 [章节执行器](../../../src-tauri/src/chapter_audio/execution.rs) 先检查 SenseVoice。单纯替换字保留疑点，增删才由 Qwen3-ASR 复核。两者共同确认异常时，未交付的片段最多重试一次。识别超时或重试仍失败会保留失败位置。单个识别器上限 120 秒，缺少缓存时继续按规则合成。此项增加 CPU、内存与首段等待，不代表全部漏读都能识别。

VoxCPM、MOSS Realtime 和 OmniVoice 默认旁白用固定中性样句建立参考，不用正文或私人音色。明确选择的克隆继续使用已确认的录音和逐字稿。Qwen Base 克隆提示按录音及转写校验；CustomVoice 沿用原厂 speaker。固定采样种子减少随机波动，不能保证不同句子的韵律、音色完全一致。见[宿主声音处理](../../../src-tauri/src/engine/role_voice.rs)。

Qwen 1.7B CustomVoice Vivian 在同一组 33、45、16 字切点上，种子 42 仍有语气跳变。将中文输入显式设为 Chinese、温度设为 0.65，保留原始风格选择。对照中额外的长朗读指令引入拖长停顿，温度 0.4 配合种子 7 有两组触及模型帧上限，均未采用。这组参数只在该型号中文输入且没有自定义生成参数时生效，试听与正文一致。未对其他说话人逐个试听。

VoxCPM 2B Q8 固定旁白实机三段连续试听未听到换人或参考样句混入。Nano 相同三段回读完成，之前整段跳过的交屋期限内容已读出。结果限于本次样本，详见[验证记录](../../../openspec/changes/stabilize-chapter-narration/validation.md)。

## Nano 直角引号

2026-12-26，《故乡》对话中，Nano 会在『』附近产生额外音节，短插入可能未被双识别器拦截。连续单元的推理副本移除「」和『』，不改原文、归属或标点范围。复测对话开头未再听到多余音节。Nano 采样仍有随机性，省略号后曾出现气声。静音处理不会剪除带明显能量的气声，也不能纠正生僻字读音。

### 2026-12-31 断句偏好与实际用量

桌面工作区的朗读设置默认推荐 WeTTS，用户可改为仅用规则。原先只对缺少标点的长句预测，导致模型已就绪时也难判断是否生效。现在在需要拆分的中文长句上优先考虑安全的韵律候选，无有效预测时保留规则。短句和预算内可直接连续朗读的段落不强行调用模型。音色中心快速试听不进入书籍规划。

[书籍试听](../../../src-tauri/src/chapter_audio/plan/preview.rs)校验选区与首段原文，沿用已有标注或可用的本地分类，不发起在线分析。手动语气优先。生成详情区分有用预测、实际指令与未启用原因，避免把下载状态当作推理证据。章节按单元保存统计，沿用部分不计入重做耗时。验证覆盖规则回退、UTF-8、设置持久化、段落选择和局部重做。macOS 离线权重验证通过 WeTTS Baker 预测、Liudev 混合音色语气与能力检查、Kokoro 多音色整章合成。首段可播后，当前章的生成阶段与播放时钟并存，打开队列时只在浮层显示一份进度。自动化无法替代不同设备的听感验收。

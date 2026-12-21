# TTS 新模型与新趋势调研（2026-12）

日期：2026-12-21。背景：用户要求调研最近的 TTS 新模型和新趋势。CastGlean 是本地优先的中文小说听书应用，语音引擎由同级的 TaleChime 提供，目前集成 MOSS-TTS（Nano-100M、Realtime 1.7B、VoiceGenerator）、Kokoro 1.1-zh、Qwen3-TTS 0.6B/1.7B、VoxCPM2、OmniVoice 0.6B、Fun-CosyVoice3-0.5B 与 IndexTTS-2.5，另有实验性的 Fish Audio、HeyGen 云端客户端。本文只做调研，**未下载权重、未试听、未测速**，不构成任何选型决定。

数据口径与核实等级：

- **【实测】** 本次直接抓取的一手数据：Hugging Face API（仓库创建日期、30 天下载量、参数量、许可标签，取数于 2026-12-21）、模型卡原文、LICENSE 原文、llama.cpp 与 audio.cpp 的官方文档、Artificial Analysis 榜单页。
- **【转述】** 子代理打开一手页面核实后报告的内容，本次未逐条复读。
- **【二手】** 仅见于媒体报道或搜索摘要。
- **【未查到】** 公开来源没有找到，或需要登录才能读取。HF Open TTS Leaderboard 的逐模型中文数值属于后者：结果数据集需授权，Space 接口拒绝匿名调用。

## 结论

1. **现有集成站住了主线，近期没有“必须升级”的新版本。** 月下载量最大的三个中文系开源 TTS 是 OmniVoice（约 319 万）、VoxCPM2（约 139 万）、Qwen3-TTS-12Hz-1.7B（CustomVoice 约 134 万、Base 约 437 万），全部已集成。逐一核对家族后：Qwen 仍是 1 月的 Qwen3-TTS，FunAudioLLM 仍是 2025-12 的 CosyVoice3-0.5B-2512，MOSS 止于 5–6 月的 v1.5，IndexTTS 止于 8 月的 2.5，OpenBMB 止于 4 月的 VoxCPM2。阶跃、小米 MiMo、字节豆包在 2026 年没有新的朗读型开源权重。
2. **真正的新增在候选池，不在升级。** 许可宽松且含中文、体量可能上桌面的是腾讯 AuK/AuK-Flash（MIT，生成与编辑统一）、蚂蚁 Ming-3.0-tts-0.5B（MIT，44.1 kHz，川粤方言）、美团 LongCat-AudioDiT2（MIT，12-09 发布）、智谱 GLM-TTS（MIT，GRPO 后训练）、Zyphra ZONOS3-Mini（Apache-2.0，约 1 亿激活参数）、Edge0 Audio8-TTS-Realistic-Air（Apache-2.0，0.6B）。质量声望更高但许可受限的是 Fish Drama 3 与 S2 Pro、Boson Higgs TTS 3、Breeze TTS 2。
3. **本地运行时格局变了。** llama.cpp 已原生支持 TTS（`llama-tts`、`/tts` 与 OpenAI 兼容的 `/v1/audio/speech`，共 16 个模型，`ggml-org` 官方发布 VoxCPM2、Qwen3-TTS、Drama 3 的 GGUF）；独立项目 audio.cpp 覆盖 185 个音频模型族，支持 Metal，GGUF 包月下载约 1171 万。TaleChime 目前用 Candle 自行实现各模型，这两处成了新的对照实现来源。
4. **架构上四条路线并行。** Dual-AR 成为小模型的高效路线；扩散语言模型与掩码迭代（OmniVoice 及其裁剪版 Reverb-TTS）兴起；稀疏 MoE 进入 TTS（Drama 3 35B-A3B、ZONOS2、ZONOS3-Mini）；强化学习后训练和少步蒸馏从论文变成发布标配。
5. **能力上“在脚本里写舞台指示”成为共识。** 自由文本行内标签（Fish 宣称 1.5 万+ 标签、Ming 14 种标签、Higgs 控制令牌、Breeze 的 `[笑]`）、多说话人剧本生成（Drama 3 单文本 16 个角色、MOSS-TTSD、Resemble Dramabox）、音色设计、语音编辑（AuK、Fish 的 audio infill）同时出现在开源与商业两侧。
6. **商业侧：榜首易主为国产，纯 TTS 端点在退场。** Artificial Analysis 原生音色榜第一是阿里 Qwen-Audio-3.1-TTS-Plus（1359），ElevenLabs v4 列第三；开放权重第一是 Fish Drama 3（1279，总榜第 11）。OpenAI 的 `tts-1`、`gpt-4o-mini-tts` 于 2027-01-06 退役并并入 `gpt-realtime-2.1-mini`。国内云的价格约为每万字符 ¥0.55–2。
7. **许可与合规需要重新对账。** OmniVoice 模型卡写明预训练权重为 CC-BY-NC，与 TaleChime 的许可记录不一致（见「许可与合规」）。合成音频的强制标识在中、欧已进入执行期。

## 一、现有集成：下载量与家族最新版

| 已集成模型 | HF 仓库创建 | 30 天下载 | 权重许可 | 家族最新开源版 | 备注 |
| --- | --- | --- | --- | --- | --- |
| Qwen/Qwen3-TTS-12Hz-1.7B-Base | 2026-01-21 | 4,371,233 | Apache-2.0 | 即本版 | 下载量是 Qwen 系里最高的；社区 GGUF 另有约 191 万 |
| Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice | 2026-01-21 | 1,343,967 | Apache-2.0 | 即本版 | VoiceDesign 767,528；0.6B-Base 1,048,141；0.6B-CustomVoice 436,181 |
| k2-fsa/OmniVoice | 2026-03-30 | 3,194,156 | **CC-BY-NC（权重）** | 即本版 | 代码 Apache-2.0；0.61B；600+ 语言 |
| openbmb/VoxCPM2 | 2026-04-03 | 1,393,896 | Apache-2.0 | 即本版 | 2.29B；34 种语言标签；48 kHz |
| OpenMOSS-Team/MOSS-TTS-Nano-100M | 2026-04-02 | 66,812 | Apache-2.0 | 即本版 | 家族另有 v1.5（5 月）、Local-Transformer-v1.5（6 月），未集成 |
| OpenMOSS-Team/MOSS-TTS-Realtime | 2026-02-09 | 10,111 | Apache-2.0 | 即本版 | 总参数 2.33B |
| hexgrad/Kokoro-82M-v1.1-zh | 2025-02-27 | 97,101 | Apache-2.0 | 即本版 | 基座 Kokoro-82M 月下载 1380 万，仍是全站第一，没有 v2 |
| FunAudioLLM/Fun-CosyVoice3-0.5B-2512 | 2025-12-11 | 124,351 | Apache-2.0 | 即本版 | 社区有 GGUF、ONNX、MLX 移植 |
| IndexTeam/IndexTTS-2.5 | 2026-08-10 | 33,356 | bilibili 模型许可 | 即本版 | 五种语言；audio.cpp 已支持含 Metal 的本地运行【转述】 |

均为【实测】。GGUF 已是这些模型的主要使用路径之一：社区 Qwen3-TTS GGUF 月下载约 191 万，OmniVoice GGUF 约 102 万，`ggml-org` 官方的 VoxCPM2 GGUF 发布一个月约 11 万。

## 二、2026 年新模型盘点

### 2.1 国内团队

| 模型 | 发布 | 参数 | 要点 | 中文 | 许可 | 核实 |
| --- | --- | --- | --- | --- | --- | --- |
| [tencent/AuK](https://huggingface.co/tencent/AuK)、AuK-Flash | 2026-08-18，09-09 宣布开源 | 1.5B | 统一自然语言指令接口：零样本与指令 TTS、内容与声学编辑、副语言编辑、语音增强、音源分离；Flash 为 4 步蒸馏 | zh、en（Flash 标签） | MIT | 实测（模型卡） |
| [inclusionAI/Ming-3.0-tts-0.5B](https://huggingface.co/inclusionAI/Ming-3.0-tts-0.5B) | 2026-09-22 | 0.5B 骨干（Qwen2.5-0.5B）+ DiT 头，权重合计 1.48B | 44.1 kHz；零样本克隆、音色设计、自由风格控制、显式情绪/语速/音高/音量；四川话与粤语；14 种行内标签 | zh、en、de、es、fr、ko、ja | MIT | 实测 |
| [meituan-longcat/LongCat-AudioDiT2](https://huggingface.co/meituan-longcat/LongCat-AudioDiT2-NAR-3.5B)（AR-2.5B、NAR-3.5B） | 2026-12-09 | 2.5B / 3.5B | 波形潜空间扩散 TTS；AR 与 NAR 统一后训练：NFT 语音奖励微调加 DMD 少步蒸馏，提速 7–20 倍；附训练代码与 LoRA | zh、en | MIT | 实测（模型卡） |
| [zai-org/GLM-TTS](https://huggingface.co/zai-org/GLM-TTS) | 2025-12-10 | 未查到 | LLM 出语音 token，Flow Matching 出声；GRPO 多奖励（相似度、CER、情绪、笑声）；音素级多音字控制 | zh、en | MIT | 实测 |
| [OpenMOSS-Team/MOSS-TTS-v1.5](https://huggingface.co/OpenMOSS-Team/MOSS-TTS-v1.5) | 2026-05-25 | 8.49B | 零样本克隆、长文、token 级时长控制、拼音/IPA 纠音；新增显式停顿 `[pause 3.2s]`，克隆一致性提升 | 31 种语言，含粤语 | Apache-2.0 | 实测 |
| OpenMOSS-Team/MOSS-TTS-Local-Transformer-v1.5 | 2026-06-04 | 4.55B | 改用 MOSS-Audio-Tokenizer-v2，原生 48 kHz 立体声；其余同上 | 31 种语言 | Apache-2.0 | 实测 |
| [OpenMOSS-Team/MOSS-TTSD-v1.0](https://huggingface.co/OpenMOSS-Team/MOSS-TTSD-v1.0) | 2026-02-08 | 未查到 | 面向播客、有声书、配音的长篇多说话人对话模型：长时连贯、轮次控制、短参考克隆 | 20 种语言 | Apache-2.0 | 实测 |
| [fishaudio/s2-pro](https://huggingface.co/fishaudio/s2-pro) | 2026-03-09 | 4.56B（慢 AR 4B + 快 AR 400M） | Dual-AR，RVQ 10 码本约 21 Hz；1000 万小时以上训练；强化学习对齐；自由文本行内标签，宣称支持 1.5 万种以上；SGLang 流式 | 中文列为一等语言 | Fish Audio Research License，仅非商用 | 实测（模型卡与许可） |
| [fishaudio/drama-3](https://huggingface.co/fishaudio/drama-3) | 2026-10-01 | 35B，激活 3B | MoE 混合注意力加 Codebook-MTP；单文本最多 16 个说话人标签；长文自动分块并逐块流式 | 80 种以上语言 | Fish Audio Community License，见「许可与合规」 | 实测 |
| [BreezeBlue/Breeze-TTS-2](https://huggingface.co/BreezeBlue/Breeze-TTS-2) | 2026-08-25 | 3.47B | 开放式自然语言指令：免参考的音色设计、带参考的音色导演；行内事件 `[笑]` `[叹气]`；发布时自称 AA 榜开放权重第一 | zh、en | 代码 Apache-2.0，权重仅研究与非商用 | 实测 |
| [IndexTeam/IndexTTS-2.5](https://huggingface.co/IndexTeam/IndexTTS-2.5) | 2026-08-10 | 0.8B | 新增日、西、阿语，语速控制，拼音、CMU、假名纠音；官方自述长文分段后静音拼接，不建模跨段韵律 | zh、en、ja、es、ar | bilibili 模型许可 | 转述 |
| [k2-fsa/OmniVoice](https://huggingface.co/k2-fsa/OmniVoice) | 2026-03-30 | 0.61B | 扩散语言模型式架构：非因果 Qwen3 骨干逐轮填充被掩码的编码帧（架构描述取自 llama.cpp 对其裁剪版 Reverb-TTS 的说明）；600+ 语言；官方给最低 RTF 0.025；`[laughter]` 与拼音纠音 | 含中文 | 代码 Apache-2.0，权重 CC-BY-NC | 实测 |

2026 年没有新的朗读型开源权重的系列【实测，按 HF 组织检索】：字节（MegaTTS3 仍是 2025-03）、阶跃（Step-Audio-R1.1 是语音推理模型）、小米（MiMo-Audio-7B 仍是 2025-09）；科大讯飞与百度未查到。美团是例外，12-09 发布了 LongCat-AudioDiT2。

### 2.2 国际团队

| 模型 | 发布 | 参数 | 要点 | 中文 | 许可 | 核实 |
| --- | --- | --- | --- | --- | --- | --- |
| [Zyphra/ZONOS3-Mini](https://huggingface.co/Zyphra/ZONOS3-Mini) | 2026-11-09 | 0.90B，激活约 1 亿 | 43 种语言；克隆与音色设计（年龄、口音、质感）；可在手机、笔记本和浏览器（WebGPU）实时运行；单次最长约 10 分钟，80 ms 首音 | 含普通话 | Apache-2.0 | 实测；运行时与长文数据为转述 |
| [Zyphra/ZONOS2](https://huggingface.co/Zyphra/ZONOS2) | 2026-06-11 | 8B，激活约 9 亿 | 首批开源 MoE TTS 之一；官方推理仅 Linux x86_64 + CUDA，单条约 1 分钟 | 一等语言 | Apache-2.0 | 转述 |
| [bosonai/higgs-tts-3-4b](https://huggingface.co/bosonai/higgs-tts-3-4b) | 2026-06-04 | 4.65B | 面向语音对话；8 码本 25 fps 延迟模式；`<\|category:value\|>` 行内控制；102 种语言，中文在 CER 低于 5 的一档 | 含中文 | 研究与非商用许可，另有创作者使用授权 | 实测 |
| Resemble AI 全家：[Chatterbox 中文专精包](https://huggingface.co/ResembleAI/Chatterbox-Multilingual-zh-cmn)、Nano、Flash、[Dramabox](https://huggingface.co/ResembleAI/Dramabox) | 2026-04 至 05 | 0.5B；110M；3.3B 基座 | 中文专精包是国际团队少见的中文微调；Turbo 与 Nano 是 1 步蒸馏；Flash 是块扩散流式；Dramabox 是 LTX-2.3 音频支路的 IC-LoRA，提示词驱动剧本 | 仅中文专精包含中文 | MIT（Dramabox 为 LTX-2 社区许可） | 实测（元数据），细节转述 |
| [Edge0/Audio8-TTS-Realistic-Air](https://huggingface.co/Edge0/Audio8-TTS-Realistic-Air) | 2026-10-14 | 0.60B | DualAR，架构参照 Fish S2 Pro；44.1 kHz 编解码器；11-16 起官方提供 llama.cpp GGUF，含克隆与流式 | 含中文、粤语 | Apache-2.0 | 实测 |
| [nvidia/magpie_tts_multilingual_357m](https://huggingface.co/nvidia/magpie_tts_multilingual_357m) | 2025-12-11，2026 年多次迭代 | 约 364M | 使用 GRPO 做偏好对齐；5 个固定说话人；克隆功能出于安全考虑移除 | 含中文 | NVIDIA Open Model | 转述 |
| [HumeAI/tada-3b-ml](https://huggingface.co/HumeAI/tada-3b-ml)、tada-1b | 2026-01 至 02 | 4.23B；2.16B | 文本与语音 1:1 对齐的 tokenizer：每个文本 token 一步生成整段语音，不再有固定帧率 | 语言代码写作 `ch`，是否中文未核实 | Llama 3.2 | 实测 |
| [nari-labs/Dia2-2B](https://huggingface.co/nari-labs/Dia2-2B) | 2025-11-15 | 1.92B | 流式对话 TTS，`[S1]` `[S2]` 说话人标签，单次最长 2 分钟；路线图上有 Rust 语音引擎 Sori | 仅英语 | Apache-2.0 | 实测 |
| [Supertone/supertonic-3](https://huggingface.co/Supertone/supertonic-3) | 2026-05-06 | 约 99M | ONNX 端侧；31 种语言；`<laugh>` `<breath>` 表情标签 | 无中文 | OpenRAIL | 实测；代码库 2026-07 归档为转述 |
| [mistralai/Voxtral-4B-TTS-2603](https://huggingface.co/mistralai/Voxtral-4B-TTS-2603) | 2025-11-17 | 未查到 | 70 ms 延迟，20 个预置音色 | 无中文 | CC-BY-NC-4.0 | 实测（元数据） |
| [fishaudio/realtime1-mini-thinker](https://huggingface.co/fishaudio/realtime1-mini-thinker)、atd | 2026-12-11 | 35B-A3B | 全双工语音代理：Thinker 直接听原始音频并推理，ATD 每 320 ms 做轮次检测；非朗读模型 | 未查到 | other | 实测 |

微软、OpenAI、Google、Meta、Apple 的 HF 组织在 2026 年没有新的开放权重 TTS【转述】；微软的 VibeVoice 在 2026 年只更新了 ASR【实测】。Kyutai 的 Pocket TTS（100M）、Sesame CSM、Orpheus、OuteTTS、F5-TTS、Parler-TTS 没有新版本。

### 2.3 端侧与微型模型

| 模型 | 发布 | 参数 | 要点 | 许可 |
| --- | --- | --- | --- | --- |
| [gradium/phonon-31m-en](https://huggingface.co/gradium/phonon-31m-en)、phonon-40m 系列 | 2026-10-19 | 31M–50M | Pocket TTS 系的流式小模型；31m-en 月下载约 53 万；另有五语版本 | CC-BY-NC-4.0 |
| [ampixa/sanoTTS](https://huggingface.co/ampixa/sanoTTS) | 2026-07-13 | 10 万–227 万 | 可在 ESP32 上实时；自称在 HF Open TTS Leaderboard 的 CPU 流式类首音 2.1 ms；含中文标签 | GPL-3.0 |
| [KittenML/kitten-tts-2](https://huggingface.co/KittenML/kitten-tts-2) | 2026-09-30 | 1.7B | 语音语言模型，S3 编码 token，上下文克隆 | Stellon 社区许可 |
| [Ekam/Libra-TTS](https://huggingface.co/Ekam/Libra-TTS) | 2026-11-19 | 0.31B | 16 种语言含中文，8 个音色；自称英文错误率低于 Kokoro-82M 与 Qwen3-TTS | Apache-2.0 |
| [herimor/voxtream3](https://huggingface.co/herimor/voxtream3) | 2026-12-06 | 0.47B | 全流式：逐词入、逐帧出，首个音频包 20 ms；GGUF q8 在单核 CPU 实时；80 种语言含中文，单次最长 5 分钟 | CC-BY-NC-4.0 |
| [KingNish/Chotu-TTS-v0.3](https://huggingface.co/KingNish/Chotu-TTS-v0.3)、[n4ze3m/tiny-voca](https://huggingface.co/n4ze3m/tiny-voca)、[naklecha/caramel-2](https://huggingface.co/naklecha/caramel-2) | 2026-11 至 12 | 未查到；4.5M；1.1B | 均为英语；tiny-voca 四线程约 70 倍实时；caramel-2 面向 Apple Silicon，发布五天获 367 赞 | Apache-2.0 |

### 2.4 2026 年时间线

- **1 月**：Qwen3-TTS 开源（01-21）、Supertonic 2、Hume TADA-1B、Kyutai Pocket TTS。
- **2 月**：MOSS 全家桶（MOSS-TTS、Realtime、TTSD v1.0、VoiceGenerator）、TADA-3B-ML。
- **3 月**：Fish S2 Pro 开放权重（03-09）、k2-fsa OmniVoice（03-30）。
- **4 月**：VoxCPM2（04-03）、MOSS-TTS-Nano-100M、Resemble Dramabox 与 Chatterbox Nano、中文专精包。
- **5–6 月**：Supertonic 3、MOSS-TTS-v1.5、Higgs TTS 3（06-04）、ZONOS2（06-11）、audio.cpp 首个版本（06-25）。
- **8 月**：IndexTTS-2.5（08-10）、腾讯 AuK（08-18，09-09 开源）、Breeze TTS 2（08-25）、`ggml-org` 的 Qwen3-TTS GGUF（08-03）。
- **9 月**：蚂蚁 Ming-3.0-tts（09-22）、HF Open TTS Leaderboard（09-30）、ElevenLabs v4【转述】。
- **10 月**：Fish Drama 3（10-01）、Audio8-TTS-Realistic-Air（10-14）、Gradium Phonon。
- **11 月**：ZONOS3-Mini（11-09）、`ggml-org` 的 Drama 3 与 VoxCPM2 GGUF（11-16、11-21）、Libra-TTS。
- **12 月**：美团 LongCat-AudioDiT2（12-09）、Fish Realtime1-Mini（12-11）、豆包 Seed TTS 3.0 API【二手】。

## 三、趋势

| 趋势 | 证据 |
| --- | --- |
| Dual-AR 成为小模型高效路线 | Fish S2 Pro（4B + 400M）、Audio8-TTS（0.6B）同属此架构；与标准自回归 LLM 同构，可直接复用 SGLang、vLLM 的批处理与前缀缓存 |
| 扩散语言模型与掩码迭代 | OmniVoice 用非因果骨干逐轮填充掩码帧，官方给最低 RTF 0.025；Reverb-TTS 是它的裁剪版；Chatterbox-Flash 用块扩散做流式 |
| 稀疏 MoE 进入 TTS | Drama 3（35B-A3B）、ZONOS2（8B）、ZONOS3-Mini（0.9B）；“大总参、小激活”同时换到质量和吞吐 |
| 强化学习后训练成标配 | GLM-TTS 的 GRPO、Fish S2 Pro 的强化学习对齐、NVIDIA Magpie 的 GRPO、LongCat 的 NFT、IndexTTS-2.5 的 RL 版本 |
| 少步蒸馏换速度 | LongCat-AudioDiT2 提速 7–20 倍，AuK-Flash 4 步，Chatterbox Turbo 与 Nano 1 步 |
| 在脚本里写舞台指示 | 自由文本行内标签取代固定情绪枚举：Fish、Ming、Higgs、Breeze、Supertonic 各有一套；彼此不通用 |
| 多说话人与长文专门化 | Drama 3 的 16 角色标签、MOSS-TTSD、Dramabox、ZONOS3-Mini 的 10 分钟、MOSS v1.5 的显式停顿 |
| 语音生成与编辑合流 | AuK 一个模型覆盖合成、改词、变调、降噪、分离；Fish 把 audio infill 做成标准端点 |
| 高采样率下放 | VoxCPM2 与 MOSS Local-Transformer-v1.5 为 48 kHz，Ming、Audio8、ZONOS3-Mini 为 44.1 kHz；流式小模型仍守 22–24 kHz |
| 实时与全双工语音代理 | Fish Realtime1-Mini、MOSS-TTS-Realtime、Dia2；商业侧 OpenAI、xAI、Amazon 把 TTS 并入会话模型 |
| 评测走向客观指标 | HF Open TTS Leaderboard 用 Qwen3 ASR 算 WER/CER、RTFx、首音时延和 WavLM 相似度，补足投票式榜单对开源模型的覆盖不足 |

HF 官方博客对 Open TTS Leaderboard 的阶段性结论（2026-09-30，【实测】）：英文可懂度领先的是 Kokoro-82M、Supertonic 3、S2 Pro；多语种强的是 OmniVoice、S2 Pro、Fun-CosyVoice3-0.5B-2512；在克隆条件下 VoxCPM2 与 Higgs TTS 3 的平均 WER 反而更好；流式首音在 GPU 与 CPU 上都突出的是 Pocket TTS。榜单当时 Artificial Analysis 的 92 个模型里只有 16 个是开放权重。中文视图可在 [Space 内切换](https://huggingface.co/spaces/hf-audio/open_tts_leaderboard?languages=zh)。

## 四、本地运行时与部署生态

| 运行时 | 现状 | 与本项目的关系 | 核实 |
| --- | --- | --- | --- |
| [llama.cpp TTS](https://github.com/ggml-org/llama.cpp/blob/master/docs/multimodal/tts.md) | 经 `libmtmd` 支持 16 个模型：Qwen3-TTS、Pocket TTS、Phonon、Soprano、LFM3-Audio、Chatterbox、Drama 3、ZONOS3、S2 Pro、YuE2、MiniMax Music 3、Hibiki、Kokoro、tiny-voca、VoxCPM2、Reverb-TTS。工具是 `llama-tts` 与 `llama-server` 的 `/tts`、`/v1/audio/speech` | 已覆盖 Qwen3-TTS 与 VoxCPM2。VoxCPM2 支持括号音色设计与免转写克隆，尚不支持参考接续与坏例重试；Qwen3-TTS 带 `--tts-speaker-text` 时进入更接近的 ICL 克隆 | 实测（官方文档） |
| [audio.cpp](https://github.com/0xShug0/audio.cpp) | 基于 ggml 的音频推理框架，185 个模型族、268 个以上变体；CUDA、HIP、Vulkan、Metal、WebGPU、SYCL、CPU；2026-06-25 首发，12-13 发布 v0.9.8-mr3；自带 WebUI、LoRA、TTS 工作台；[GGUF 包](https://huggingface.co/audio-cpp/audio.cpp-gguf)月下载 11,711,891 | 已支持 IndexTTS-2.5、AuK、Drama 3、Ming、MOSS、CosyVoice3 等；逐模型列出原许可与商用条件 | 实测（README） |
| [mlx-audio](https://github.com/Blaizzy/mlx-audio) | TTS 清单含 Qwen3-TTS、VoxCPM2、OmniVoice、ZONOS3-Mini、Higgs v3、Drama 3（4 bit）、Ming-3.0、MOSS、LongCat-AudioDiT、Chatterbox、Phonon；未列 IndexTTS 与 CosyVoice | 可作为 macOS 上的官方对照 | 实测（README） |
| [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/tts/index.html) | KittenTTS、PocketTTS、Supertonic、ZipVoice、Matcha、Kokoro 多语 v1.1、VITS 等 | 轻量端侧为主 | 转述 |
| Candle、burn | Candle 只有 MetaVoice-1B、Parler-TTS 示例；burn 无 TTS | 没有现成的 Rust TTS 运行时可复用，TaleChime 的自绘实现仍是独一份 | 转述 |

【转述】另有一个与 CastGlean 同为 Rust + Tauri 的桌面应用 Higgs Audio v3 Studio，用移植的 C++/CUDA 实现在本地跑 Higgs Audio v3，说明“Rust 宿主加原生推理内核”这条路上已有同类。

## 五、商业 API 与榜单

### 5.1 Artificial Analysis（2026-12-21 抓取，名次动态）

| 口径 | 前列 | 说明 |
| --- | --- | --- |
| [原生音色](https://artificialanalysis.ai/text-to-speech/leaderboard/provider-voice) | ① Qwen-Audio-3.1-TTS-Plus 1359 ② Eleven v4 Turbo 1346 ③ Eleven v4 1341 ④ Fish Audio S3 Pro 1340 ⑤ MOSS-TTS-2.0-Pro-Preview 1310 ⑥ StepAudio 3 TTS 1309 ⑨ Gemini 3.8 Flash TTS 1287 ⑪ **Fish Audio Drama 3 1279** | 共 112 个模型，20 个开放权重；Drama 3 是开放权重第一 |
| [克隆音色](https://artificialanalysis.ai/text-to-speech/leaderboard/controlled-voice) | ① QwenAudio4-TTS-Preview 1263 ② MOSS-TTS-2.0-Pro-Preview 1248 ③ Qwen-Audio-3.1-TTS-Plus 1217 ④ Seed TTS 3.0 1215 ⑤ HeyGen Voice 1189 ⑪ Eleven v4 1159 | 同一模型在两个口径下名次差异很大：Eleven v4 是第三与第十一 |

两张榜均为【实测】（WebFetch 读取页面）。开放权重在克隆口径下的后排名次【转述】：Drama 3 第 24（1072）、Fish S2 Pro 第 38（1009）。

### 5.2 厂商动向

| 厂商 | 现状 | 核实 |
| --- | --- | --- |
| ElevenLabs | v4 自称“迄今最具表现力”，全新架构，音频标签 `[laughs]` `[whispers]` 可带音效，说话人身份跨重生成稳定，单次最多 1 万字符，90 多种语言，专业音色克隆回归；v4 Turbo 首音约 150 ms（自报） | 实测（官方页） |
| OpenAI | `tts-1`、`tts-1-hd`、`gpt-4o-mini-tts` 于 2027-01-06 退役，替代者 `gpt-realtime-2.1-mini`；`gpt-realtime`、`gpt-audio` 等于 2027-01-20 退役，替代者 `gpt-realtime-2.1`、`gpt-audio-1.5` | 实测（弃用页） |
| Google | Gemini 3.8 Flash TTS 与 Flash-Lite TTS；单次最多 2 个说话人，行内标签与轮级风格元数据 | 转述 |
| 火山引擎 | 豆包 Seed TTS 3.0（2026-12-01），80 多个情感标签、17 种中文方言 | 二手 |
| 阿里云百炼 | `qwen3-tts-flash`、`qwen-audio-3.1-tts-plus`、`cosyvoice-v3.5` 系列；`qwen3-tts-flash` 每万字符 ¥0.8 | 转述 |
| 腾讯云 | 大模型音色每万字符 ¥0.55–1.2 | 转述 |
| Fish Audio | 云端 S3 Pro 与 Drama 3；Drama 3 支持导演指令、词级标签、audio infill；S3 系列每百万 UTF-8 字节 15 美元，Drama 3 为 50 美元 | 转述 |
| MiniMax、xAI、Amazon | MiniMax Speech 2.8；xAI grok-voice-3.0；Amazon Nova 2.5 Sonic。后两者是语音到语音会话模型 | 转述 |
| PlayHT、LMNT | 已关停 | 二手；LMNT 官网为实测（子代理） |

单功能 TTS 端点的生命周期只有一到两年。TaleChime 的 `talechime-cloud-tts` 目前接 Fish 与 HeyGen，Fish 的 S1 将于 2026-12-31 退役【转述】。

## 六、许可与合规

### 6.1 许可分化

| 阵营 | 模型 |
| --- | --- |
| MIT / Apache-2.0 | Qwen3-TTS、VoxCPM2、CosyVoice3、MOSS 全家族、AuK、Ming-3.0-tts、LongCat-AudioDiT2、GLM-TTS、ZONOS2、ZONOS3-Mini、Audio8-TTS、Libra-TTS、Chatterbox 系列、VibeVoice、Kokoro |
| 仅研究或非商用 | OmniVoice 权重、Fish S2 Pro、Breeze TTS 2、Voxtral TTS、Phonon、voxtream3、Reverb-TTS |
| 有条件商用 | Fish Drama 3（见下）、Higgs TTS 3（内嵌产品需商业授权）、KittenTTS 2、IndexTTS-2.5（bilibili 专用许可，商用条件未查到） |

Fish Drama 3 的 [Fish Audio Community License v1.0](https://huggingface.co/fishaudio/drama-3/blob/main/LICENSE)（2026-10-13 更新，【实测】原文）：研究与个人使用免费；年营收低于 50 万美元可免费商用；任何形式的托管服务都需另行签约；分发须保留署名；不得克隆未获同意的可识别自然人；不得用其输出训练竞争的语音模型；输出归使用者所有。模型卡把许可称作 Community License，而 HF 元数据仍写 `fish-audio-research-license`，两者以 LICENSE 文件为准。

**需要更正的记录。** [k2-fsa/OmniVoice 模型卡](https://huggingface.co/k2-fsa/OmniVoice#license)写明：“代码以 Apache 2.0 发布。预训练模型因训练数据（如 Emilia）的限制采用 CC-BY-NC 许可。”TaleChime 固定的提交 `c5fdb5cb` 上的 README 已是这句原文【实测】，而 TaleChime `crates/omnivoice/SOURCE.md` 与验收记录写的是“生成器 Apache-2.0”。个人收听属于非商用范围，不受影响；但 CastGlean 已公开发行，许可说明应与上游一致。这一条不在本次调研范围内改动，建议另行核对修正。

### 6.2 监管

- 中国《人工智能生成合成内容标识办法》自 2025-09-01 施行：音频须带语音提示等显式标识，文件元数据须带生成属性等隐式标识【实测，子代理核对原文】。
- 欧盟 AI Act 第 50 条自 2026-08-02 适用：合成音频须机器可读标记，深度伪造须在首次接触时披露【转述】。
- 美国 NO FAKES Act 于 2026-05-21 重新提出，尚未成法；各州法碎片化【转述】。
- 北京互联网法院 2024 年的声音人格权案确立“录音制品授权不等于声音 AI 化授权”【二手】。
- 水印方面 SynthID-Audio、ElevenLabs 水印与 C2PA 互不兼容；检测开始转向挑战应答式语音验证码与防克隆掩蔽【转述】。

对个人收听场景，这些义务主要落在服务提供者；CastGlean 不分发合成音频，当前影响是音色来源需为本人或已授权。

### 6.3 有声书行业

Amazon 的 ACX 仍要求真人朗读，合成朗读只能走带标签的 Virtual Voice 通道；Spotify 自 2025-02 起接受 ElevenLabs 朗读的有声书；中文平台以 AI 主播加广告的免费模式规模化，上传须显著标识【均转述】。自托管工具 [ebook2audiobook](https://github.com/DrewThomasson/ebook2audiobook) 已支持 50 个以上引擎，包括 OmniVoice、Qwen3-TTS、VoxCPM2、Drama 3；[audiblez](https://github.com/santinic/audiblez) 仍只用 Kokoro【转述】。

## 七、对 CastGlean 与 TaleChime 的含义

以下是调研得出的观察，不是决定；任何新后端都应先立 OpenSpec。

- **短期价值在把已集成的用深。** 中文系开源的主线模型已经都在；继续解决长文复读、切分段语速不一致、多角色串读，比换模型更有收益。各家族社区的已知问题可作为回归用例：VoxCPM2 高并发下句首句尾数字复读、IndexTTS-2.5 切分段间语速差异【转述】。
- **值得进入候选实测的，按与现有 Rust / Metal 栈的契合度排序。** ZONOS3-Mini（Apache-2.0，约 1 亿激活，官方 GGUF、MLX 与 ggml Metal 路径）；Audio8-TTS-Realistic-Air（Apache-2.0，0.6B，llama.cpp 原生）；Ming-3.0-tts-0.5B（MIT，方言与标签控制最细）；MOSS-TTS-v1.5 与 MOSS-TTSD（与已集成的 MOSS 同一 tokenizer 家族）；AuK-Flash（后期修音）；LongCat-AudioDiT2（刚发布，待观察）。
- **Drama 3 本地不可行，但协议值得借鉴。** 35B MoE 的 4 bit 版本峰值约 26–32 GB，超过本机 24 GiB（TaleChime 的 [Fish Drama 3 计划](../../../talechime/docs/knowledge/plans/fish-drama-3-2026-12-19.md)已记录）。它的说话人标签与行内事件标签，可以作为章节标注格式的参考。
- **运行时路线多了一个选项。** llama.cpp 与 audio.cpp 对同一批模型给出了经过大量使用的参考实现和 GGUF 转换流程，可用于数值对照、定位新模型的移植难点，或评估经 FFI 接入的代价。是否偏离 Candle 自绘属于架构决定。
- **行内标签不互通。** 每个模型的标签体系各自为政，章节标注如果要在模型之间迁移，需要宿主维护一张“统一语义到各模型标签”的映射。
- **云端客户端留意退役时间。** Fish S1 于 2026-12-31 退役，OpenAI 的 TTS 端点在 2027 年 1 月退役。
- **评测可以直接复用公开集。** Seed-TTS eval（含中文）、CV3-Eval、MiniMax 多语种集都是公开的，HF Open TTS Leaderboard 的评测方法已有博文说明，适合做中文长文的固定回归。

## 八、未核实与边界

- 没有任何听感、速度、内存实测；榜单名次是 2026-12-21 的快照。
- HF Open TTS Leaderboard 的逐模型中文数值未取得：结果数据集 `hf-audio/tts_leaderboard_results` 需要授权，Space 的接口对匿名调用返回错误。
- Hugging Face TTS Arena 当日名次未能抓取。
- 【转述】条目依赖子代理对一手页面的阅读，本次未逐条复读；【二手】条目只见于媒体。
- IndexTTS-2.5 的 bilibili 许可、Higgs TTS 3 的商业授权条款、Fish 托管服务条款对“随应用分发”的适用性，都需要逐字阅读许可文本后才能下结论，本文未做。
- 开发机以外的 Windows 与 CUDA 环境未在本次调研范围内。

## 来源

- Hugging Face API：`/api/models?pipeline_tag=text-to-speech`（按点赞、下载、创建时间排序）及各模型的 `/api/models/<id>`、`/raw/main/README.md`、`LICENSE`，取数于 2026-12-21。
- 模型卡：[OmniVoice](https://huggingface.co/k2-fsa/OmniVoice)、[S2 Pro](https://huggingface.co/fishaudio/s2-pro)、[Drama 3](https://huggingface.co/fishaudio/drama-3)、[AuK](https://huggingface.co/tencent/AuK)、[Ming-3.0-tts-0.5B](https://huggingface.co/inclusionAI/Ming-3.0-tts-0.5B)、[GLM-TTS](https://huggingface.co/zai-org/GLM-TTS)、[ZONOS3-Mini](https://huggingface.co/Zyphra/ZONOS3-Mini)、[Higgs TTS 3](https://huggingface.co/bosonai/higgs-tts-3-4b)、[MOSS-TTS-v1.5](https://huggingface.co/OpenMOSS-Team/MOSS-TTS-v1.5)、[Breeze TTS 2](https://huggingface.co/BreezeBlue/Breeze-TTS-2)、[Audio8-TTS-Realistic-Air](https://huggingface.co/Edge0/Audio8-TTS-Realistic-Air)、[LongCat-AudioDiT2](https://huggingface.co/meituan-longcat/LongCat-AudioDiT2-NAR-3.5B)、[TADA](https://huggingface.co/HumeAI/tada-3b-ml)、[Dia2](https://huggingface.co/nari-labs/Dia2-2B)、[Supertonic 3](https://huggingface.co/Supertone/supertonic-3)、[voxtream3](https://huggingface.co/herimor/voxtream3)、[Realtime1-Mini](https://huggingface.co/fishaudio/realtime1-mini-thinker)
- 运行时：[llama.cpp TTS 文档](https://github.com/ggml-org/llama.cpp/blob/master/docs/multimodal/tts.md)、[audio.cpp](https://github.com/0xShug0/audio.cpp)、[mlx-audio](https://github.com/Blaizzy/mlx-audio)、[sherpa-onnx TTS](https://k2-fsa.github.io/sherpa/onnx/tts/index.html)
- 榜单与评测：[Artificial Analysis 原生音色](https://artificialanalysis.ai/text-to-speech/leaderboard/provider-voice)、[克隆音色](https://artificialanalysis.ai/text-to-speech/leaderboard/controlled-voice)、[HF Open TTS Leaderboard 博文](https://huggingface.co/blog/open-tts-leaderboard)、[Space](https://huggingface.co/spaces/hf-audio/open_tts_leaderboard)
- 商业：[ElevenLabs v4](https://elevenlabs.io/v4)、[OpenAI 弃用页](https://developers.openai.com/api/docs/deprecations)、[Fish Audio 定价](https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits)、[阿里云百炼价格](https://help.aliyun.com/zh/model-studio/model-pricing)、[腾讯云计费](https://cloud.tencent.com/document/product/1073/34112)、[豆包 Seed TTS 3.0 报道](https://www.ithome.com/1/034/953.htm)
- 监管：[标识办法原文](https://www.cac.gov.cn/2025-03/14/c_1743654684782215.htm)、[欧委会第 50 条说明](https://digital-strategy.ec.europa.eu/en/faqs/transparency-obligations-under-article-50-ai-act)、[NO FAKES Act 重提新闻稿](https://salazar.house.gov/media/press-releases/salazar-dean-blackburn-coons-bipartisan-colleagues-reintroduce-no-fakes-act)
- 本地记录：TaleChime `README.md` 的后端表、`docs/licenses.md`、`crates/omnivoice/SOURCE.md`、`docs/knowledge/plans/fish-drama-3-2026-12-19.md`

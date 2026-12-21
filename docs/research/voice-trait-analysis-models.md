# 音色特征分析模型调研（2026-12）

日期：2026-12-21。背景：用户问有没有模型能判断一段音色的特征，例如解析成「御姐音」「萝莉音」。这接在同日「18 岁角色配成老成声音」的诊断之后：`improve-age-aware-voice-casting` 已为角色侧定义 `VoiceAge / VoicePitch / VoiceTimbre / VoiceDelivery`，但音色侧的事实目前只有性别和描述文本里的年龄关键词，Kokoro 100 个与 MOSS 18 个预置没有画像，设计里把「声学年龄模型」列为 Non-Goal。

数据口径与核实等级：

- **【实测】** 本次直接读取的一手材料：Hugging Face API（创建日期、30 天下载量、许可标签）、模型卡原文、arXiv 摘要页与 HTML 全文、Google Patents 原文，以及本机小样本实测（第五节）。
- **【转述】** 搜索工具摘要，未打开原页面。
- **【未查到】** 公开来源没有找到，或需要登录才能读取。

> **实施更新**（2026-12-21）[第八节](#八跨录音复测与集成决定)记录跨录音复测和当前实现。[第九节](#九原生运行时与量化复测)记录最终 Rust 与 ONNX 路线，替代第八节的 Python 运行时。精确年龄、声线类型与预置全覆盖暂未采用。

## 首轮结论

1. **能判一部分，没有模型能直接给出「御姐音／萝莉音」。** 性别可以判得很准；听感年龄有区分度但不细；音高、音质、表达方式，现有模型都给不出稳定结果。国内平台用的那套声线标签是「自己标数据训分类器」得到的，虎牙 2021 年的专利写得很清楚，模型和数据都没有公开。
2. **专用小模型比通用大模型靠谱。** Apache-2.0 的 `empiriolabsai/speaker-gender` 与 `speaker-age` 是现成可用的（含中文测试、自带 ONNX int8）。最常被引用的 audeering 年龄性别模型是 CC-BY-NC-SA，不能随应用分发。
3. **通用音频大模型不适合做音色事实。** 2026-10 的 StyleInstructCaps 基准测了 9 个模型：指令跟随强不等于风格描述有依据，同人一致性很差；OpenMOSS 公布的 13 维语音描述表里，最好的模型性别约 4.7/5、年龄约 4.0/5、音质约 3.4/5。本机实测 Qwen2.5-Omni-7B 得到同样的结论。
4. **本机 22 个官方音色的实测给出一个超出本问题本身的发现：** 四个独立模型一致显示，「成熟」设计组只比「青年」组听老 1–5 岁，女声两组几乎没有差别，全库听感年龄约在 21–40 岁。这为「官方音色趋同」提供了年龄维度上的声学证据，也意味着官方目录里的 `age` 字段是设计意图，不是听感事实。
5. **建议按特征分别取材：** 性别用分类器，听感年龄用分类器的期望值并允许人工改，音高用 F0 这类确定性声学量，声线类型先用「性别 × 听感年龄 × F0 × 音色／表达」规则推导。要真正做准声线类型，需要自建带标签的中文音色样本训小分类器。不建议在应用里放通用 Omni 模型做实时音色描述。

## 一、问题拆解：音色特征分别该由谁判

| 特征 | 可用手段 | 可靠性 | 建议来源 |
| --- | --- | --- | --- |
| 性别 | 说话人分类器、音色描述模型、Omni | 高（本机 21–22/22） | `empiriolabsai/speaker-gender` |
| 听感年龄 | 年龄分类器（分档或连续） | 中（真人朗读上档位命中 53.8%，相邻 92.9%；TTS 声未校准） | `empiriolabsai/speaker-age`，取期望年龄并人工可改 |
| 音高 | F0 中位数等声学特征；模型 | 声学量高；模型无区分度 | 确定性声学计算，按性别内分位分档 |
| 音质、表达 | 音色描述模型、Omni | 低到中 | 暂以人工描述与设计标签为准 |
| 声线类型（御姐／萝莉等） | 无直接模型 | — | 规则推导为派生标签；或自建标注集训小分类器 |

## 二、候选模型清单

| 模型 | 类型与规模 | 许可 | 输出 | 公开评测 | 备注 |
| --- | --- | --- | --- | --- | --- |
| [empiriolabsai/speaker-gender](https://huggingface.co/empiriolabsai/speaker-gender) | wav2vec2-xls-r-300m 微调，316M | Apache-2.0 | female / male 概率 | 43 种语言朗读声平衡准确率 0.973 | 2026-11-20 发布，ONNX int8；本机实测见第五节 |
| [empiriolabsai/speaker-age](https://huggingface.co/empiriolabsai/speaker-age) | w2v-BERT 2.0 微调，581M | Apache-2.0 | teens、20s…70+ 七档概率 | 40 种语言 56,765 条，档位 53.8%、相邻 92.9%；中文（台湾）48.8% / 95.6% | 2026-11-24 发布；模型卡写明儿童声、耳语、歌唱未测；ONNX q8 818 MB |
| [audeering/wav2vec2-large-robust-24-ft-age-gender](https://huggingface.co/audeering/wav2vec2-large-robust-24-ft-age-gender) | wav2vec2-large，24 层，317M | **CC-BY-NC-SA-4.0** | 连续年龄 + child / female / male | 论文 arXiv 2306.16962 | 月下载约 183 万，是该类模型的事实标准；不可随应用分发 |
| [laion/Timbre-Whisper](https://huggingface.co/laion/timbre-whisper) | Whisper Small 微调，约 244M | CC-BY-4.0（需署名） | 结构化音色标签 + 英文概括 | 模型卡无评测 | 2025-12 发布，月下载 93；训练目标文本由 Gemini 生成，数据以英文视频博客为主；仓库只有权重，分词器要用 `openai/whisper-small` |
| [OpenMOSS-Team/MOSS-Audio](https://huggingface.co/OpenMOSS-Team/MOSS-Audio-4B-Instruct) | 音频大模型，4B / 8B，中英 | Apache-2.0 | 文本（转写、描述、问答） | 13 维语音描述 11 维领先，见第三节 | 2026-04 发布；需要 `trust_remote_code` 或 SGLang 分支；社区 GGUF 只给 CrispASR 用，llama.cpp 不支持 |
| [Qwen3-Omni-30B-A3B](https://huggingface.co/Qwen/Qwen3-Omni-30B-A3B-Captioner) | 全模态大模型，30B-A3B | 模型卡写 Apache-2.0，HF 标签为 other，采用前核对 LICENSE | 文本；Captioner 只收音频、不收提示词 | StyleInstructCaps 中的通用模型之一 | 官方与社区 GGUF 可在 llama.cpp 跑；另有 DashScope 的 Captioner API |
| [Qwen2.5-Omni-7B](https://huggingface.co/Qwen/Qwen2.5-Omni-7B) | 全模态大模型，7B | 同上 | 文本 | — | llama.cpp 原生支持；本机实测见第五节 |
| [Anime-Speech-Japanese-Captioner](https://huggingface.co/NandemoGHS/Anime-Speech-Japanese-Captioner) | Qwen3-Omni Captioner 微调 | CC-BY-NC-4.0 | 日语结构化描述，含 profile、pitch_timbre 字段 | 无 | 训练数据是日语游戏语音；只作「Captioner 可以按领域微调出结构化音色描述」的方法参考 |
| [laion/voiceclap-large-v2](https://huggingface.co/laion/voiceclap-large-v2) | 声音-文本对比模型，基座 7B | CC-BY-4.0 | 音频与文本向量相似度 | 情绪基准为主 | 适合「用一句话描述找相近音色」，不适合做分类 |
| [Orange/Speaker-wavLM-tbr](https://huggingface.co/Orange/Speaker-wavLM-tbr) | WavLM 音色嵌入 | 以模型卡为准 | 只含音色特征的嵌入向量 | — | 适合音色相似度与去重 |

均为【实测】。HF 上以「speaker age」「voice trait」「声线」「御姐」「萝莉」等关键词检索，除上表外没有找到有维护的声线分类模型。

TaleChime 里已有两套说话人嵌入可直接复用：CAM++（192 维，`crates/indextts/src/campplus.rs` 的 Candle 实现与 `crates/cosyvoice3/src/frontend/ort_models.rs` 的 ONNX 实现）和 Qwen3-TTS 的 ECAPA-TDNN。它们是自训小分类器的现成特征底座。TaleChime 的 workspace 已有可选的 `ort` 依赖，CosyVoice3 在用。

## 三、公开证据：通用音频大模型做说话人描述的真实水平

- **StyleInstructCaps**（[arXiv 2610.33036](https://arxiv.org/abs/2610.33036)，2026-10-15）把「说话风格描述」定义为指令跟随任务，测了 Audio-Flamingo-3、Voxtral-Mini-3B、Voxtral-Small-24B、Qwen2-Audio-7B、MERaLiON、MOSS-Audio、Audio-Flamingo-Next、Qwen3-Omni、SALMONN，并以 GPT-Audio 作闭源参照。要点：通用模型里元数据依据性最好的是 MOSS-Audio（10 分制 6.32），专门为风格描述训练的 SALMONN 变体达到 7.35；同人一致性上通用模型很弱（ARI 约 0 到 0.19）；论文结论是这类专门训练能显著改善依据性和一致性。基准语料以英语为中心，没有按年龄的逐项结果。【实测】
- **MOSS-Audio 的 13 维语音描述表**（模型卡，LLM 评审 5 分制）：MOSS-Audio-8B-Instruct 性别 4.68、年龄 3.98、口音 4.57、音高 3.68、音质 3.41、情绪 3.31、个性 3.27；Qwen3-Omni-Instruct 对应为 4.44、3.94、4.36、3.59、3.09。性别一维明显可靠，其余只是中等。【实测】
- **WavBench**（[arXiv 2602.12135](https://arxiv.org/abs/2602.12135)，2026-02）的声学子集把说话人年龄、性别、口音等列为副语言维度。具体数字本次没有取。【实测，摘要页】

## 四、国内「声线」标签体系怎么来的

- **虎牙专利 [CN113282509A](https://patents.google.com/patent/CN113282509A/zh)**（申请 2021-06-15，授权 2023-11-10）是目前和「御姐音／萝莉音」最贴近的公开方案。主音色 12 类：女声为萝莉音、少女音、御姐音、少萝音、少御音；男声为受音、青年音、叔音、青受音、青叔音；幼儿为正太音、幼齿音。上面再叠两层辅音色，一层是四字形容词（如「清新俊逸」），一层是社会角色（如「学长音」），组合成「青年音-清新俊逸-学长音」。做法是共享编码层的多任务 BiGRU + DNN，标签由专家标注标准样本、再带非专家标注生成辅助样本。**模型和数据集均未公开。**【实测】
- 陪玩、配音类 App 普遍使用「萝莉音、少女音、御姐音、正太音、大叔音」这类标签，由平台给配音员人工打标。【转述】
- 阿里云智能语音交互有独立的「性别识别」接口目录页（2026-06-17 更新）；搜索摘要称返回性别和儿童／成年／老人三档，接口细节本次没有读到。【转述与未查到】

## 五、本机小样本实测

### 5.1 方法

- 样本：已安装的 22 个官方音色包（release 1.0.0）里的 `reference.wav`，24 kHz 单声道，每条 4.6–13.1 秒。设计标注取自 `src-tauri/src/voices/official/catalog.json`：女声 12 个（青年 6、成熟 6），男声 10 个（青年 5、成熟 5），另有五档设计音高。
- 模型与运行方式：speaker-gender、speaker-age、audeering 24 层版、Timbre-Whisper 走 PyTorch CPU FP32；Qwen2.5-Omni-7B 用 llama.cpp 的 Q4_K_M 与 Q8_0 投影文件，温度 0，抽样两条先转写核对音频通路无误。
- 环境：Apple M4 Pro、24 GiB。探针脚本与结果在 `../castglean-voice-trait-probe/`，不入库。

设计标注是意图，不是人工听感的真值；样本只有 22 条且全部是 TTS 设计声，所以下表说明的是模型之间是否一致，以及音频是否体现设计，不是模型的准确率。

### 5.2 性别：可靠

| 模型 | 命中 | 说明 |
| --- | --- | --- |
| speaker-gender | 21 / 22 | 置信度最小 0.61、中位 0.84、最大 0.94；错的是 mature-f-03（设计女声、强势锐利），判男 0.61 |
| audeering 24 层版 | 22 / 22 | 输出列顺序为 female、male、child |
| Timbre-Whisper | 22 / 22 | 标签前缀 female / male |
| Qwen2.5-Omni-7B，结构化提示 | 22 / 22 | 同一段音频重复两次，22 条输出完全相同 |
| Qwen2.5-Omni-7B，自由描述 | 16 / 22 | 6 条把性别说错，22 条只有 11 种不同句式，其中 8 条一字不差 |

### 5.3 听感年龄：模型听不出「成熟」

| 设计组 | speaker-age 期望年龄（均值，范围） | audeering 连续年龄（均值，范围） | Qwen2.5-Omni 判「中年」 |
| --- | --- | --- | --- |
| 女青年（6） | 31.9（24.6–37.0） | 24.7（23–28） | 0 / 6 |
| 女成熟（6） | 33.1（26.3–37.3） | 27.8（24–34） | 1 / 6 |
| 男青年（5） | 24.9（22.2–27.4） | 26.1（21–33） | 0 / 5 |
| 男成熟（5） | 29.4（21.8–36.4） | 30.8（24–40） | 2 / 5 |

- speaker-age 的期望年龄按各档中点加权。全部 22 条只落在 teens、20s、30s 三档，没有一条进入 40s；若以「青年对应 20s、成熟对应 40s」计，命中 5/22，相邻 19/22。
- Timbre-Whisper 把 22 条全部描述为 young adult。
- Omni 的结构化输出里 19 条是「25 岁」、3 条是「45 岁」。
- 女声里 young-f-05（溪宁，设计青年）的期望年龄 37.0，高于 mature-f-01、mature-f-03、mature-f-04 三个「成熟」声。
- 例外：narrator-01（远川，成熟男声、沉稳温厚）是全库唯一被两个模型都听到 36–40 岁的声音。

有两种解释本次分不开：这些声音确实没有做出成熟感，或者 TTS 语音缺少年龄线索，模型对 TTS 声系统性偏年轻。两者的区分要靠人工盲听，这也正是 `improve-age-aware-voice-casting` 任务 3.3 安排的「同句对白盲听」。

### 5.4 音高：模型无区分度，F0 有

- Qwen2.5-Omni 的结构化输出把 22 条全部答成「中」；Timbre-Whisper 把 12 个女声里的 11 个答成 soprano、high-pitched。
- 自写的 YIN 式 F0 中位数与设计音高对得上。女声各档的中位数：低 177 Hz，中低 172 / 188 Hz，中 187–288 Hz，中高 233–277 Hz，高 318 Hz，Spearman 0.78。男声为 0.38，且自写提取器在低男声上有倍频错误，需要在正式实现里换稳健的提取器。

### 5.5 声线类型与音质词

- Omni 的结构化输出只有 4 种声线标签：少女音 11、青年音 6、大叔音 4、御姐音 1，音质词只有 5 种组合（「清脆/明亮」占 14 条）。它实际上是按「性别 × 自己猜的年龄」套规则，年龄猜错则标签跟着错：11 个成熟设计里只有 3 个拿到成熟类标签（御姐音 1、大叔音 2），5 个成熟女声被标成少女音。
- Timbre-Whisper 的标签词表较细（明亮度、气声、鼻音、紧张度、共鸣、声重等），但在本组样本上几乎没有区分。

### 5.6 开销

空载、CPU FP32、每条参考音频：speaker-gender 约 1.0 秒，speaker-age 约 2.4 秒，audeering 约 0.5 秒。speaker-age 权重 2.3 GB（官方 ONNX q8 为 818 MB）。Qwen2.5-Omni-7B Q4_K_M 加投影约 6.2 GB，未单独计时。

## 六、对 CastGlean 的含义

以下保留首轮建议。复测后采用的方案、阈值与覆盖范围见第八节。

1. **音色侧事实按特征分来源。** 性别接 speaker-gender；听感年龄接 speaker-age，输出期望年龄而不是硬档位，作为可改的建议；音高用确定性声学量；`VoiceTimbre`、`VoiceDelivery` 暂不交给模型。
2. **官方包与预置的标签走离线批处理。** 跑一遍模型、人工复核、固化成静态表，沿用「不修改发行包」和「新模型修订须复核画像」的既有原则，应用内不增加常驻模型。这样 Kokoro 100 个与 MOSS 18 个无画像预置可以一次补上性别和听感年龄。
3. **应用内推理只针对导入音色。** 如果要做，用官方 ONNX int8 走 TaleChime 现有的 `ort`；Candle 里已有 Whisper，将来若微调 Timbre-Whisper 可直接复用。
4. **声线类型先做派生标签。** 标签表可参考虎牙的 12 类，由「性别 × 听感年龄 × F0 × 音色／表达」规则推导并标明来源是推导。要做准，需要 200–500 条人工标注的中文音色样本，在 CAM++ 或 ECAPA 嵌入上训一个小头，或微调 Timbre-Whisper。
5. **对 `improve-age-aware-voice-casting` 的输入。** 工作区里未提交的实现把描述文本中的「成熟」映射为 `MiddleAged`，并据此做冲突排除。本节实测说明，至少首期 22 声的「成熟」在听感上接近 30 岁，与 `YoungAdult`（18–34）大面积重叠。把设计标签当作硬事实之前，建议先完成任务 3.3 的盲听，并考虑把音色侧年龄标为「待核验」而不是直接排除。
6. **对官方库第二期的输入。** 女声青年与成熟两组在听感年龄上没有差别；narrator-04 被 speaker-age 听成二十岁上下（期望 21.8），mature-m-01 被两个模型分别听成 26 岁与青年。第二期做老者、少年等特色组时，需要把「听感年龄落点」作为验收项，不能只看设计描述。
7. **不建议：** 在应用里放 30B 级 Omni 做实时音色描述（内存大、结果不稳）；分发 audeering 模型（非商业许可）；直接采用 Anime-Speech-Japanese-Captioner（非商业许可，训练数据为日语成人向游戏语音）。
8. **后续调研：** 语音-文本对比模型（ParaSpeechCLAP、LAION CLAP2）与同一批 22 个音色的实测见 [ParaSpeechCLAP 与同类语音-文本对比模型调研](speech-text-contrastive-voice-models.md)。它们同样给不出御姐音／萝莉音，但适合做「角色描述 → 音色排序」和「合成候选是否读出设计风格」的校验；用「中年 − 年轻」提示差值区分设计上的成熟与青年，CLAP2-M 的 AUC 为 0.85。

## 七、未核实与边界

- 没有做人工听感标注，第五节不能当作模型准确率，也不能据此断定某个音色「应该是几岁」。
- MOSS-Audio 与 Qwen3-Omni Captioner 没有在本机运行。前者需要执行模型仓库里的自定义代码，后者 30B 级在本机内存上过重。
- speaker-age 发布不到一个月，除作者自测外没有第三方验证；TTS 声上的表现没有公开数据。
- F0 由自写提取器计算，低男声有倍频错误，只能说明趋势。
- Timbre-Whisper 的提示格式模型卡没有给出，本次用无强制前缀的解码方式得到结构化输出，其他格式未系统比较。
- 阿里云「性别识别」接口的返回字段与计费未读到原文。

## 八、跨录音复测与集成决定

2026-12-21 在 Apple Silicon M4 Pro、24 GiB 上，用官方目录版本 `8f1aa0d0538c0d1eacaec98f7e10650aa83f5c2d` 的 22 条参考音频及对应的 22 条合成试听做配对。另把参考录音各分两半得到 44 个片段。按音色 ID 配对，核验录音摘要。对照中试听同时改变了台词和合成过程，反映换录音后的稳定程度。没有人工盲听真值，也没有独立测试集，不能据此报告准确率或推广到个人录音。

| 方法 | 参考与试听对照 | 决定 |
| --- | --- | --- |
| speaker-gender | 参考与目录一致 21/22，试听 22/22。参考前后半段一致 22/22 | 最高分 ≥ 0.70 时展示，参考保留 19 条，全部与对应试听预测一致 |
| speaker-age | 最高分年龄段相同 17/22。用 15、25 至 75 岁作各档代表值计算加权均值，配对绝对差中位数 1.75 岁，最大 7.72 岁；半段间为 1.78 和 8.62 岁 | 最高分 ≥ 0.50 才展示年龄段。参考保留 11 条（20 多岁 2 条、30 多岁 9 条），试听保留 16 条，两边都通过的 10 对中 9 对一致 |
| Timbre-Whisper 自由描述 | 首个音高与性别组合标签一致 5/22，明亮度一致 10/22。22 条试听的气声、鼻音各只输出一种标签 | 不用它生成声线文案。第五节的 Qwen2.5-Omni 也未能区分音高 |
| 高频与低频能量比 | 男、女组内秩相关分别为 0.62、0.76 | 只描述本段高频多少，避免推断性格、气声或鼻音 |

### 基频与语调

以下为按目录男声、女声分组计算的 Spearman ρ，比较同一组音色在参考与试听里的排序。起伏按有声帧基频的 12 × log₂(P90 / P10) 计算，单位为半音。

| 测量方式 | 基频中位数（男 / 女） | 语调起伏（男 / 女） |
| --- | --- | --- |
| Praat 自相关 | 0.89 / 0.92 | 0.54 / 0.84 |
| Praat 互相关 | 0.88 / 0.89 | 0.85 / 0.86 |
| WORLD DIO + StoneMask | 0.89 / 0.91 | 0.95 / 0.88 |

选 WORLD，主要依据是起伏更稳定。其基频中位数跨录音绝对差中位数 9.5 Hz，最大 69.1 Hz，起伏绝对差中位数 1.2 半音。低声旁白 narrator-01 在 Praat 自相关下参考与试听分别为 25.2、5.1 半音，WORLD 的参考值为 77 Hz、4.3 半音。对照使用 parselmouth 0.4.7 和 pyworld 0.3.5。

### 首轮实现（运行时已由第九节替代）

[本地分析](../../tools/voice-traits/README.md)使用两个专用分类器的 safetensors 权重及 CPU 推理。WORLD 搜索 65–500 Hz，帧移 10 ms。至少 80 个有声帧且占比 ≥ 20%。起伏取整后 ≤ 7 半音标平稳，≥ 11 标起伏大。取活跃 40 ms 帧的 1.5–5 kHz 与 50–1500 Hz 能量比中位数，取整后 ≤ −20 dB 标高频较少，≥ −14 dB 标较多。这些是初筛阈值，受录音设备和台词影响。

内置 22 条参考录音的分析，未批量分析 Kokoro、MOSS 预置。Rust 宿主调用真实模型，先发送损坏音频再逐条复核 22 条，均与静态表一致，全程约 51 秒（含加载）。选角仅在已有权限下使用音高等软提示，推测的性别和年龄只供查看与搜索。[规格](../../openspec/changes/analyze-library-voices/specs/voice-trait-analysis/spec.md)记录恢复和权限边界。

## 九、原生运行时与量化复测

2026-12-21，在同一台 M4 Pro 上固定 22 条官方参考音频，沿用性别 0.70、年龄段 0.50 的显示门槛。按文件摘要校验官方量化模型。先用原有特征提取器配合 ONNX Runtime CPU，再用 [Rust 原生实现](../../crates/voice-analysis/src/lib.rs)独立解码、重采样、提取特征和推理。表中比较对象为原 PyTorch FP32，显示一致包含双方均留空。

| 路径 | 性别首选一致 | 年龄首选一致 | 性别显示一致 | 年龄显示一致 |
| --- | ---: | ---: | ---: | ---: |
| 原特征提取器 + ONNX 量化 | 22/22 | 22/22 | 22/22 | 21/22 |
| Rust + ONNX 量化 | 22/22 | 22/22 | 22/22 | 22/22 |

Rust 与 FP32 的最高分绝对差中位数分别约 0.0046、0.0061，最大约 0.0174、0.0158。原特征提取器下 young-m-03 的 20 多岁分数从 0.491 升至 0.504，Rust 下为 0.49988。保留固定阈值，不对单个样本作特判。Rust 的三项取整声学值也逐条匹配原表。宿主测试从独立 Hub 缓存加载两个模型并复核 22 条录音用时 25.12 秒（本机单次测量，含文件校验，未计下载）。另用一条录音模拟导入，依次验证无模型、仅性别、随后补齐年龄。最后一步没有重复加载性别模型，原人工描述未变。这些指标衡量实现一致性，不代表人耳年龄判断准确率。

[模型中心](../../src-tauri/src/engine/voice_models.rs)按需下载两个独立模型。无模型也可用 WORLD 和 RustFFT 测量。应用进程不执行 Python。实测先从官方仓库取回文件，再通过本地 HTTP 测试端点和独立 Hub 缓存验证宿主的计划确认、分段传输、字节计数、摘要校验、再次盘点和试推理。尚未做打包应用直接从公网下载的验收。详见[用法与复测](../../tools/voice-traits/README.md)。

## 来源

- StyleInstructCaps：https://arxiv.org/abs/2610.33036 ，https://styleinstructcaps.github.io
- WavBench：https://arxiv.org/abs/2602.12135
- speaker-age：https://huggingface.co/empiriolabsai/speaker-age ；speaker-gender：https://huggingface.co/empiriolabsai/speaker-gender
- audeering 年龄性别模型：https://huggingface.co/audeering/wav2vec2-large-robust-24-ft-age-gender ，论文 https://arxiv.org/abs/2306.16962
- Timbre-Whisper：https://huggingface.co/laion/timbre-whisper ；BUD-E Whisper：https://huggingface.co/laion/BUD-E-Whisper_V1.1
- MOSS-Audio：https://huggingface.co/OpenMOSS-Team/MOSS-Audio-4B-Instruct ；GGUF 转换说明 https://huggingface.co/cstr/MOSS-Audio-4B-Instruct-GGUF
- Qwen3-Omni：https://github.com/QwenLM/Qwen3-Omni ，https://huggingface.co/Qwen/Qwen3-Omni-30B-A3B-Captioner
- Qwen2.5-Omni GGUF：https://huggingface.co/ggml-org/Qwen2.5-Omni-7B-GGUF
- 虎牙专利：https://patents.google.com/patent/CN113282509A/zh
- Anime-Speech-Japanese-Captioner：https://huggingface.co/NandemoGHS/Anime-Speech-Japanese-Captioner
- VoiceCLAP：https://huggingface.co/laion/voiceclap-large-v2 ；音色嵌入：https://huggingface.co/Orange/Speaker-wavLM-tbr
- 阿里云性别识别目录页：https://help.aliyun.com/zh/isi/developer-reference/gender-recognition

## 真人样例中心与 ECAPA

2026-12-21，macOS arm64。取 [AISHELL-3 普通话朗读](https://huggingface.co/datasets/AISHELL/AISHELL-3/tree/f20d5db4a31fe779ef07bb1af4ea92da5c786622) 中至少有两句的 B/C/D 组共 104 人，按说话人 ID 作为随机种子，从排序后的文件名抽取两句。按性别分组，用 B（14–25 岁）与 C、D 合并组比较。测试每对时排除双方，用其他人第一句的单位向量分别求平均并归一化，再比较双方第二句的余弦分差。ECAPA 排对 972/1170，CAM++ 964/1170，按音高 821/1170。两句话均相差不超过两个半音时，分别排对 217/267、219/267、150/267。1170 对中有 1072 对是女声，且反复使用相同录音，不能据此断言 ECAPA 优于 CAM++。这也无法区分 18 岁和 25 岁。

发布版取全部 104 人各第一句生成四个中心，分别有男声 14、7 人与女声 67、16 人。仅聚合中心与编码器配套分发。和上次的合成少年样例相比，真人男声的年轻组音高反而较低。描述合成指令不宜直接用于定义真人听感。清冷、磁性和沙哑缺少足够的人工听感标签，暂不纳入。

从 [Qwen3-TTS 0.6B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base/tree/5d83992436eae1d760afd27aff78a71d676296fc) 抽出 76 个原始 BF16 speaker_encoder 张量。固定[发布版本](https://huggingface.co/yexiyue/talechime-resources/tree/1933134b213b9cd46099cbb0c1ade969f88be17d/native/castglean-voice-traits-v1)经两次独立空缓存下载验证。四条录音的两组分差与原始模型相差不超过 0.0001。绝对分差约 0.002 内不推荐方向，这是工程保守阈值，尚无盲听校准。例外包括 mature-m-02，男声组倾向年轻，与设计目标不一致。保持年龄资格和人工选择优先。

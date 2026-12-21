# ParaSpeechCLAP 与同类语音-文本对比模型调研（2026-12）

日期：2026-12-21。背景：用户在[音色特征分析模型调研](voice-trait-analysis-models.md)之后，要求调研 ParaSpeechCLAP 及其同类模型。这类模型把一段语音和一句文字描述放进同一个向量空间，用途是「用文字给声音打分或排序」，正好对应选角里「角色描述 ↔ 音色」的匹配，以及「这段合成是否读出了要求的风格」的校验。

与现状的关系：那份文档的第八、九节与变更 `analyze-library-voices` 记录了已落地的部分——`crates/voice-analysis` 用 Rust 原生 `ort` 推理性别与年龄两个 ONNX 分类器，另测基频、起伏与频谱，模型推测不参与硬排除；文末「真人样例中心与 ECAPA」记录了同日完成的第 3 组任务：用 Qwen3-TTS 的 ECAPA 编码器加 AISHELL-3 的 104 位说话人聚成的四个年龄组中心，保存同性别组内「年轻 − 成熟」的余弦分差，作为同档候选的辅助线索。本文实测的「用文本提示得到同类分差」是同一目标的另一条路线，见第五节。

数据口径与核实等级：

- **【实测】** 本次直接读取的一手材料：Hugging Face API（创建日期、30 天下载量、许可标签、文件清单）、模型卡原文、GitHub 仓库的源码与配置、Crossref 元数据，以及本机小样本实测（第四节）。
- **【转述】** 抓取工具对论文页面的提取结果，数字没有二次核对。
- **【未查到】** 公开来源没有找到，或接口限流没有取到。

## 结论

1. **ParaSpeechCLAP 是 2026 年 3 月 UT Austin 发表在 Interspeech 2026 的风格专用对比模型。** 音频端 WavLM-Large，文本端 Granite-Embedding-278M 多语言，输出 768 维向量，约 6 亿参数，权重 MIT。它分内在属性（说话人级：音高、音质、清晰度、音量、节奏）和情境属性（语句级：情绪、说话方式）两种，另有合并版。它不建模性别和年龄，训练与评测都以英语为中心。
2. **同类模型分三层。** 风格专用的语音-文本对比模型：ParaCLAP（2024）→ ParaSpeechCLAP（2026）→ VoiceCLAP（2026）；通用音频-文本对比模型：LAION-CLAP（2023）→ CLAP2（2026-10）；全模态嵌入模型：LCO-Embedding-Omni、e5-omni、EmbeddingGemma 2 等。按 CLAP2 论文的 MAEB 均值，CLAP2-L（3.4 亿参数）53.6 最高，10 亿参数以上的全模态模型多在 48–53.5（Qwen2-Audio、Qwen2.5-Omni 的向量只有 24–35），旧的 2 亿参数级 CLAP 只有 35–38。
3. **公开数字说明「用文字判属性」仍然粗。** ParaSpeechCLAP-Intrinsic 在自家评测上属性分类 UAR 46.6%、检索 R@1 18.6%。
4. **本机 22 个官方音色的实测：** 三个模型性别都是 21–22/22；用「中年 − 年轻」的提示差值区分设计上的成熟组与青年组，CLAP2-M 的 AUC 是 0.85，高于上一份文档里专用年龄分类器 speaker-age 的 0.66；女声音高与设计音高的 Spearman，ParaSpeechCLAP-Intrinsic 为 0.68。但原生标签在我们的 TTS 声上大面积退化（清晰度 22 条全判成「结巴」），御姐／萝莉类提示实际只起性别代理的作用。
5. **最直接的用途是检索与重排，不是打标签。** 把 22 条设计描述作为查询，CLAP2-M 让 17 条的正确音色进前五（R@1 5/22），ParaSpeechCLAP-Intrinsic 为前五 13/22。同一音色拆成前后两半，两个模型都有 21/22 能在 22 个音色里找回自己。
6. **中文提示：性别稳定，细粒度不如英文。** ParaSpeechCLAP-Intrinsic 中文性别提示 22/22、与英文相似度相关 0.989，中文年龄 AUC 0.70（英文 0.80）；CLAP2-M 中文性别提示也是 22/22，中文年龄 AUC 0.40（无效）。细粒度排序应先把角色画像翻成英文描述。
7. **建议：** 定位为排序与校验工具，不当作音色事实的来源。近期有两个落点：一是官方包生产线的「克隆是否读出设计风格」校验与候选重排；二是与已实现的「真人样例声线」分差做同样本对比——两者目标相同、数据基础不同，对比模型的分差不需要采集和发布真人样本。首选 CLAP2-M（Apache-2.0，1.53 亿参数，0.6 GB），需要中文提示直接可用或音色相似度时加 ParaSpeechCLAP-Intrinsic（权重 MIT，训练数据带非商业许可血统）。以上均未拍板、未立 OpenSpec、未改代码。

## 一、ParaSpeechCLAP 是什么

| 项目 | 内容 |
| --- | --- |
| 论文 | *ParaSpeechCLAP: A Dual-Encoder Speech-Text Model for Rich Stylistic Language-Audio Pretraining*，Anuj Diwan、Eunsol Choi、David Harwath，Interspeech 2026，[arXiv 2603.28737](https://arxiv.org/abs/2603.28737)（v1 2026-03-30，v2 2026-06-20） |
| 代码 | [ajd12342/paraspeechclap](https://github.com/ajd12342/paraspeechclap) |
| 权重 | `ajd12342/paraspeechclap-intrinsic`、`-situational`、`-combined`，各 2274 MiB（约 2.38 GB），FP32，MIT；2026-03-21 上传、2026-09-28 更新，月下载 0、点赞 1 |
| 音频端 | `microsoft/wavlm-large`（317M），末层隐状态均值池化；推理时 16 kHz 原始波形，训练时截断或补齐到 10 秒 |
| 文本端 | `ibm-granite/granite-embedding-278m-multilingual`（278M），取 CLS；提示最长 512 |
| 投影 | 两端各两层线性（无偏置）加 GELU、残差、LayerNorm，进 768 维，L2 归一化 |
| 损失 | 双向 InfoNCE，可学习温度；内在模型另加 BCE 分类损失，类别向量来自每个标签 6 条 Gemini-2.5-Pro 改写的文本，并做逆频率均衡采样 |
| 训练 | ParaSpeechCaps（Expresso、EARS、VoxCeleb、Emilia 子集），内在 2412 小时、情境 298 小时；28 个内在标签、23 个情境标签；4500 步，4×A40 |
| 许可 | 权重 MIT；训练数据 ParaSpeechCaps 为 CC-BY-NC-SA 4.0 |

架构、文件与许可见模型卡与仓库源码，训练细节为论文提取。【实测与转述】

三个权重的用途：

- **Intrinsic**：说话人级属性。论文里内在属性的分类与检索都是它最好。
- **Situational**：语句级情绪与说话方式。
- **Combined**：两类混合的复合描述。复合检索最好，单项不如专用版。

三种用法（均出自仓库）：

- 相似度：一段音频与一句描述的余弦相似度。
- 零样本分类：把候选词套进模板「A person is speaking in a {label} style.」取最高。内置属性与候选词：pitch（shrill、nasal、deep）、texture（silky、husky、raspy、guttural、vocal-fry）、clarity（crisp、slurred、lisp、stammering）、rhythm（flowing、punctuated、hesitant、singsong、monotonous）、volume（booming、authoritative、loud、hushed、soft），以及 21 个情境词。
- Best-of-N 重排：作为奖励模型，从 N 条 TTS 候选里挑出最符合风格描述的一条。

论文自报结果：【转述】

| 评测 | 指标 | Intrinsic | 对比 |
| --- | --- | --- | --- |
| 内在属性检索（2819 条、64 条提示） | R@1 / R@10 | 18.62 / 65.23 | ParaCLAP 在 ParaSpeechCaps 上微调后 11.49 / 60.69 |
| 内在属性分类 | UAR / F1 | 46.58 / 38.27 | WavLM 分类器 VoxProfile-VQ 为 41.40 / 40.24 |
| 情境属性检索 | R@1 / R@10 | 24.79 / 88.82 | 同上微调版 15.64 / 72.55；原版 ParaCLAP 0.41 |
| 情境属性分类 | UAR / F1 | 56.30 / 58.01 | 同上微调版 23.91 / 23.57 |
| 复合检索 | R@1 / R@10 | 14.31 / 52.17（Combined） | 两个专用版分别 1.53、12.71 |
| TTS Best-of-N（N=10） | 内在标签召回 / CMOS | 57.9% → 62.4% / 3.61 → 3.70 | 真值为 73.1% / 4.04 |

基线只有随机投影、ParaCLAP 与 WavLM 分类器，没有和 LAION-CLAP、MS-CLAP 这类通用模型比。作者自述的限制：复合版落后于专用版；分类结果对提示措辞敏感；内在模型倾向过度预测高频标签。

## 二、同类模型全景

### 2.1 风格或副语言专用的语音-文本对比模型

| 模型 | 发布 | 结构 | 许可 | 备注 |
| --- | --- | --- | --- | --- |
| [ParaCLAP](https://huggingface.co/KeiKinn/paraclap) | Interspeech 2024，Jing、Triantafyllopoulos、Schuller | `audeering/wav2vec2-large-robust-12-ft-emotion-msp-dim` + BERT-base | HF 标签只写 cc，变体不明 | 训练于 MSP-Podcast，只有情境标签；ParaSpeechCLAP 的前身与基线 |
| ParaSpeechCLAP | Interspeech 2026 | 见第一节 | 权重 MIT | 首次覆盖说话人级内在属性 |
| [VoiceCLAP](https://huggingface.co/laion/voiceclap-large-v2) | 2026-06，LAION | LCO-Embedding-Omni-7B 上的 rank-16 LoRA | CC-BY-4.0 | 七个语料、约一半描述由 MOSS-Audio 生成；基准以情绪为主；另有训练血统全为商业可用的 `voiceclap-commercial` |
| [Anime-Speech-Japanese-Captioner](https://huggingface.co/NandemoGHS/Anime-Speech-Japanese-Captioner) | 2025-11 | Qwen3-Omni Captioner 微调 | CC-BY-NC-4.0 | 不是对比模型，但同为「按领域标注 → 得到结构化音色描述」的路线，日语 |

均为【实测】，ParaCLAP 的训练细节为 ParaSpeechCLAP 论文的描述【转述】。

### 2.2 通用音频-文本对比模型

| 模型 | 发布 | 参数 | 许可 | MAEB 均值 | 备注 |
| --- | --- | --- | --- | --- | --- |
| [laion/clap-htsat-fused](https://huggingface.co/laion/clap-htsat-fused) | 2023-02 | 153M | Apache-2.0 | 35.2（unfused 版） | 月下载约 724 万；有 transformers.js 的 ONNX 版 |
| LAION Larger CLAP | 2023-10 | 194M | Apache-2.0 | 36.2 | `larger_clap_general` 月下载约 57 万 |
| MS-CLAP 2023 | 2023 | 160M | — | 37.3 | HF 接口返回 401，未能核对许可 |
| M2D-CLAP / TP-CLAP / CLAP-IPA small | — | 174–199M | — | 36.5–38.0 | 仅见于 MAEB 表 |
| [CLAP2](https://huggingface.co/laion/clap2-medium-audioxl-s1B) | 2026-10-26，LAION | 27M–340M | Apache-2.0 | 46.2–53.6 | 见下 |

CLAP2 是 LAION 在 LAION-Audio-XL（论文口径 3.65 亿对、139 万小时）上从头训练的新一代，音频端是处理对数梅尔 patch 的 NaFlex ViT，输入长度不限；OpenCLIP 与 Transformers 两种格式。五个尺寸的 MAEB-30：XXS 46.2、XS 49.1、S 51.8、M 52.3、L 53.6。训练描述由 Qwen3-Omni 与 MOSS-Audio 生成，语料 44.8% 是语音。模型卡与 HF 数据为【实测】；数据与训练细节为论文提取【转述】。

中文方面，HF 上用「clap chinese」「clap zh」等关键词没有找到有维护的权重；中文技术文章提到的 Chinese-CLAP 未能定位到仓库。【未查到】

### 2.3 全模态嵌入模型

CLAP2 论文的 MAEB 对比表里，10 亿参数以上的模型有：【转述】

| 模型 | 参数 | MAEB 均值 |
| --- | --- | --- |
| LCO-Embedding-Omni-7B | 7B | 53.5 |
| e5-omni-7B / 3B | 7B / 3B | 52.5 / 48.0 |
| BidirLM-Omni-2.5B | 2.5B | 52.4 |
| LCO-Embedding-Omni-3B | 3B | 52.3 |
| jina-v5-omni-small / nano | — / 855M | 50.4 / 51.8 |
| EmbeddingGemma 2 | 577M | 49.4 |
| OmniEmbed-v0.1 | — | 43.9 |
| Qwen2-Audio-7B / Qwen2.5-Omni-7B | 7B | 34.5 / 24.2 |

这一层通用性强，但体量对本机桌面应用过重，语音均分也不占优：语音子集上 CLAP2-L 为 54.6，EmbeddingGemma 2 为 56.6，BidirLM-Omni-2.5B 为 58.6。

### 2.4 同任务但不做对比学习的说话人特质模型

- **VoxProfile-Voice Quality**（Feng 等，2025）：ParaSpeechCLAP 的分类基线，WavLM 上的人类标注分类器，F1 略高、UAR 略低。【转述】
- [furence-ai/VoxProfile](https://huggingface.co/furence-ai/VoxProfile)：与上一条同名但无关。冻结的 TitaNet-L 说话人嵌入接两个小头，同时判性别与年龄段，MIT。韩语 AIHub 数据训练，624 条测试集上性别 98.9%，性别加年龄段联合 12 类 68.8%，年龄段准确率 30s 与 40s 最低（47.2%、45.4%）。【实测】
- *Learning Relationship Between Speaker Embeddings and Descriptions of Speaker Traits*（Xuechen Liu、Junichi Yamagishi、Xin Wang、Erica Cooper，IEEE TASLP 2026，DOI 10.1109/TASLPRO.2025.3648890）：题目与「用描述检索说话人」最贴近，正文未能读取。【未查到】

## 三、公开评测数字能说明什么

- 风格专用模型把「标签集合」从 CLAP 的通用声音事件换成了副语言词汇，检索和分类都明显高于随机与旧版 ParaCLAP，但绝对水平仍粗：内在属性分类 UAR 不到 50%，检索 R@1 不到 20%。
- 通用模型里，CLAP2 把 2 亿参数级旧 CLAP 的 MAEB 从 35–38 提到 46–53.6，零样本分类尤其强（59.9–68.6）。它不是为说话人风格训练的，训练描述里却有近一半语音。
- MAEB 的 30 个任务里有 18 个语音任务，逐任务清单在论文附录，本次没有取到，因此无法从公开数字直接判断谁更擅长性别、年龄、音高这类说话人属性。这正是第四节要实测的原因。

## 四、本机小样本实测

### 4.1 方法

- 样本与上一份文档相同：22 个官方音色的 `reference.wav`（24 kHz，4.6–13.1 秒），设计标注取自 `src-tauri/src/voices/official/catalog.json`。
- 模型：ParaSpeechCLAP-Intrinsic 与 -Combined（按论文与仓库源码自写推理，权重以 `weights_only=True` 加载，CPU FP32）；LAION CLAP2-M（OpenCLIP 4.3.0 加载，每类提示 2–3 句取均值，按模型卡建议使用完整句子）。
- 提示：性别、年龄、音高三组中英文提示；ParaSpeechCLAP 的内置属性模板；五条声线提示（萝莉、少女、御姐、青年、大叔）；22 条由目录标注译成英文的设计描述。
- 探针脚本与结果在 `../castglean-voice-trait-probe/`（`scripts/psclap.py`、`clap2.py`、`clap_extra.py`、`analyze_clap.py`，结果在 `out2/`），不入库。

设计标注是意图，没有人工听感标注；样本只有 22 条且全是 TTS 设计声。年龄与音高两行衡量的是「是否与设计一致」，不是模型准确率。

### 4.2 性别、年龄、音高

| 指标 | PSCLAP-Intrinsic | PSCLAP-Combined | CLAP2-M |
| --- | --- | --- | --- |
| 性别（英文提示命中） | 21/22（校准后 22/22） | 22/22 | 22/22 |
| 性别（中文提示命中） | 22/22 | 22/22 | 22/22 |
| 年龄 AUC：成熟 > 青年，按「中年 − 年轻」（英文） | 0.802（女 0.778 / 男 1.000） | 0.545 | **0.851**（女 0.917 / 男 0.920） |
| 年龄 AUC（中文提示） | 0.702 | 0.579 | 0.397 |
| 女声音高 Spearman（设计音高 × 「高 − 低」） | **+0.68**（中文 +0.69） | −0.58 | +0.39 |
| 男声音高 Spearman | +0.25 | +0.20 | +0.33 |

把上一份文档里的模型放到同一口径下比较「成熟 > 青年」的 AUC：speaker-age 期望年龄 0.661（女 0.583 / 男 0.720），audeering 连续年龄 0.769（女 0.833 / 男 0.760）。也就是说，在「设计上成熟」与「设计上青年」的相对区分上，CLAP2-M 与 ParaSpeechCLAP-Intrinsic 比专用年龄分类器更敏感。

这并不推翻上一份文档的结论。年龄分类器回答「听起来几岁」，全部 22 条仍落在 21–40 岁；对比模型回答的是「更像中年还是更像年轻的说法」，它捕捉的可能是语速、沉稳度这类表达方式，而不是声学年龄。对选角来说后者同样有用，但两种含义不能混用。

### 4.3 原生标签与声线提示

- ParaSpeechCLAP-Intrinsic 的内置属性：pitch 22 条里 20 条判 deep；clarity 22 条全部判 stammering；texture 只剩 silky 与 guttural 两种。Combined：pitch 只有 shrill 与 nasal；volume 15 条判 hushed。rhythm 与 volume 有一定分布，是否可靠没有验证。
- 五条声线提示的取最高结果几乎只随设计性别变化：Intrinsic 把男声 9/10 判成大叔、女声 8 判成萝莉、4 判成御姐，没有一条落在少女；CLAP2-M 把男声 8/10 判成大叔、女声 11/12 判成御姐，落在少女的只有 1 条。
- 结论与上一份文档一致：御姐音、萝莉音这类标签不能从这类模型直接得到。内置标签词表是英文口语风格分类，在中文朗读式 TTS 声上不可直接套用。

### 4.4 检索与一致性

| 指标 | PSCLAP-Intrinsic | PSCLAP-Combined | CLAP2-M |
| --- | --- | --- | --- |
| 用自身设计描述检索，R@1（22 选 1，随机 4.5%） | 3/22 | 2/22 | **5/22** |
| R@5（随机 22.7%） | 13/22 | 11/22 | **17/22** |
| 中位排名 | 5 | 6 | 3 |
| 同一音色前后两半的余弦（均值 / 最小） | 0.875 / 0.754 | — | 0.884 / 0.804 |
| 同性别不同音色的余弦 | 0.815 | 0.709 | 0.875 |
| 半段音频在 22 个音色里找回自身 | 21/22 | — | 21/22 |

ParaSpeechCLAP-Intrinsic 的音频向量同性别均值 0.815、跨性别 0.649，拉开得比 CLAP2-M（0.874 对 0.823）更大，更适合做音色相似度与去重；CLAP2-M 的文本对齐更好，更适合文字检索。

### 4.5 描述到音色的排序示例

| 查询 | ParaSpeechCLAP-Intrinsic（英文提示） | CLAP2-M（英文提示） |
| --- | --- | --- |
| 沉稳的中年男旁白，低沉温厚 | 前 4 名正好是 4 个成熟男声，首位 narrator-01 | 同样是 4 个成熟男声，首位 narrator-01 |
| 阳光的青年男，明亮有活力 | 首位 young-m-03（设计相符），其后混入成熟男声 | 首位 young-m-03，第 2 名混入女声 |
| 18 岁少女，清亮活泼 | 首位 young-f-04（设计相符），其后混入成熟女声 | 首位 young-f-01，第 2 名是成熟女声 |
| 御姐，低柔成熟 | 首位 mature-f-05，第 2、3 名是男声 | 首位是青年女声 |

「性别 + 声区」这一层的排序两个模型都可用；少女与御姐、青年与成熟之间的细区分不可靠，与 4.2 中女声两组难以区分的结果相符。中文提示下两个模型的排序都比英文提示更偏（例如「阳光的青年男」在 ParaSpeechCLAP-Intrinsic 上首位变成成熟男声 narrator-04）。

### 4.6 开销

CPU FP32、Apple M4 Pro：CLAP2-M 加载 5.2 秒、音频向量 0.053 秒/条，权重 611 MB；ParaSpeechCLAP 加载 9–12 秒、0.21 秒/条，权重 2.38 GB。Rust 侧没有现成实现：TaleChime 的 Candle 里没有 WavLM 和 CLAP2，两个仓库都只提供 safetensors，要走现有的 `ort` 需要自己导出 ONNX（Granite 官方有 ONNX，WavLM 有社区导出，CLAP2 需用 torch.onnx 导出）。

## 五、对 CastGlean 的含义

以下是建议，均未拍板、未立 OpenSpec、未改代码。

1. **定位为排序与校验工具，不是事实来源。** 它给出的是连续相似度，和已实现的「模型推测不参与硬排除」边界一致：可以进排序、做筛选、当提示，不写进画像当硬标签。
2. **与「真人样例声线」分差的关系。** 已实现的路线是 ECAPA 加 AISHELL-3 真人年龄组中心，只保存同性别组内的余弦分差；那份文档记录真人留一配对排对 972/1170，绝对分差约 0.002 内不推荐方向，mature-m-02 是与设计不一致的例外。对比模型用固定文本提示零样本得到同类的相对分差，不需要采集和发布真人样本，分差的含义由提示词定义（可以换成「活泼 ↔ 沉稳」等任意一对）。在 22 条官方音色上，CLAP2-M「中年 − 年轻」区分设计与成熟、青年的 AUC 为 0.85（女 0.917、男 0.920），ParaSpeechCLAP-Intrinsic 为 0.80（男 1.000）。两条路线的数据基础不同（普通话真人朗读，对比英语为主的网络音频），本次没有取到 ECAPA 分差在这 22 条上的数值，同样本对比还没有做。建议先做这一步再决定并存、替换或都不用；固定提示的文本向量可以离线算好，运行时只需音频塔。
3. **官方包生产线。** 目录里 22 声各有设计描述，可直接用于两件事：检查克隆样本是否读出设计风格（4.4 的「设计描述检索」就是这个检查），以及在多条克隆候选里按设计描述重排，即论文的 Best-of-N 用法。这是纯离线步骤，不增加应用内模型。
4. **选角的离线评测。** 对没有画像的预置（Kokoro 100 个、MOSS 18 个）与导入音色，用角色画像的英文描述做相似度排序，先离线对照用户实际的选角决定，看它是否优于现行的关键词重合匹配，再决定是否接入。
5. **运行时。** `crates/voice-analysis` 已有 Rust 原生解码、重采样与 `ort` 推理，CLAP2-M 与 ParaSpeechCLAP 都没有官方 ONNX，需要自己导出后按模型中心的按需下载方式接入。两者仓库只提供 safetensors：Granite 官方有 ONNX，WavLM 有社区导出（`onnx-community/wavlm-large-ONNX`），CLAP2 需用 torch.onnx 导出。本机 CPU 实测见 4.6。
6. **模型选择。** 应用或工具链若只接一个，选 CLAP2-M：Apache-2.0、参数最少、检索与年龄区分最好。ParaSpeechCLAP-Intrinsic 的权重是 MIT，但训练数据带非商业许可，随应用分发前要像 OmniVoice 那样对账。
7. **提示语言。** 中文提示可用于性别与粗声区；细粒度描述先把画像翻成英文，这一步可由现有 LLM 完成。
8. **与年龄选角变更的关系。** 音色侧年龄标签在首轮调研时取描述里的关键词。对比模型的「中年 − 年轻」差值可以作为该标签的辅助证据或待核验标记，但不能替代那份文档建议的盲听。

## 六、未核实与边界

- 没有人工听感标注；年龄与音高两项只说明与设计标注是否一致。
- 没有与已实现的 ECAPA 真人中心分差做同样本对比：该资源与实现由并行会话完成，本机缓存里没有对应修订，22 条官方音色的分差数值本次没有取到。
- CLAP2 只测了 M 一档；L 一档在 MAEB 上高 1.3 分，未测。ParaCLAP、VoiceCLAP、LCO-Embedding-Omni 等没有在本机运行。
- ParaSpeechCLAP 的提示措辞没有系统调优，作者自己说明分类结果对措辞敏感；CLAP2 的每类提示是本次自拟的 2–3 句。
- 每个音色只有一条参考音频；「一致性」用的是同一条音频的前后两半，不等于跨录音的一致性。
- MAEB 的语音任务清单、MS-CLAP 的许可、Chinese-CLAP 的仓库、TASLP 那篇论文的正文、各 GitHub 仓库的星标数都没有取到。
- 论文数字来自抓取工具对 HTML 全文的提取，引用前建议对照原文表格。

## 来源

- ParaSpeechCLAP：https://arxiv.org/abs/2603.28737 ，https://github.com/ajd12342/paraspeechclap ，https://huggingface.co/ajd12342/paraspeechclap-combined
- ParaSpeechCaps：https://arxiv.org/abs/2503.04713 ，https://github.com/ajd12342/paraspeechcaps
- ParaCLAP：https://doi.org/10.21437/interspeech.2024-1315 ，https://huggingface.co/KeiKinn/paraclap ，https://github.com/KeiKinn/ParaCLAP
- CLAP2：https://arxiv.org/abs/2611.11592 ，https://huggingface.co/laion/clap2-medium-audioxl-s1B ，https://github.com/LAION-AI/clap2
- LAION-CLAP：https://huggingface.co/laion/clap-htsat-fused
- VoiceCLAP：https://huggingface.co/laion/voiceclap-large-v2
- 全模态嵌入综述：https://arxiv.org/abs/2611.00172
- furence-ai/VoxProfile：https://huggingface.co/furence-ai/VoxProfile
- 说话人嵌入与特质描述：https://doi.org/10.1109/TASLPRO.2025.3648890

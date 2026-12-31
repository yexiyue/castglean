# 漫画伴读的视觉模型调研：文本识别、说话人区分与画面理解（2026-12）

日期：2026-12-31。背景：用户计划做漫画伴读，要求模型能识别漫画文本、区分说话人，最好能理解画面。本文承接[有声漫画调研](audio-comics.md)（需求、两种形态、管线成熟度）与[有声漫画承载方式决策](../knowledge/decisions/audio-comics-hosting.md)（留在 CastGlean 内实现、spike 先行），只回答「现在有哪些模型可用、各自到什么水平、本机和云端怎么选」。未做任何模型实测，也未改变「未排期、spike 先行」的状态。

数据口径与核实等级：

- **【一手】** 本次直接抓取：Hugging Face API（仓库、下载量、点赞、`config.json` 架构、`preprocessor_config.json`）、模型卡原文、arXiv 摘要接口与 MangaParser 论文全文、Manga-OCR-Bench 的 README、GitHub 仓库搜索接口、llama.cpp 与 mlx-vlm 官方文档。
- **【页面摘要】** 定价页经抓取工具摘要后转写（Gemini、智谱、OpenAI），逐项数字可能有转写误差，引用前以页面为准。
- **【二手】** 仅见于搜索摘要或论文落地页摘要（EMNLP 2026 零样本说话人归属）。
- **【未查到】** Qwen3.5 及更新模型在漫画上的公开准确率；Kimi 视觉接口价格与阿里云百炼的视觉模型价格（页面未抓到数字）；本机推理速度。

## 结论

1. **视觉能力已经并入各家主力模型，独立的「VL」产品线基本退场。** `config.json` 核实：Qwen3.5 全家族（0.8B、2B、4B、9B、27B、35B-A3B、122B-A10B、397B-A17B）、Qwen3.6、Qwen3.8、Qwen4、Gemma 4 全系、GLM-5.3-Flash、Kimi K3、DeepSeek V4.1-Flash 都自带视觉编码器。Qwen3-VL（2025-09/10）、GLM-4.5V/4.6V（2025-08/12）、InternVL3.5（2025-08）之后没有后继的独立 VL 版本。选型不必再找「某某-VL」，直接按尺寸选主力模型即可。
2. **三项能力的成熟度差别很大：文本识别已可用，画面理解可用，说话人归属仍是瓶颈。** 漫画上的横向证据只有 Manga-OCR-Bench（24 张图、4 种语言）和 MangaParser 论文（Manga109-s 87 卷）。前者显示传统 OCR 在漫画上不可用（EasyOCR、RapidOCR 字符错误率 34%–43%），一年前的 Qwen2.5-VL-7B 已有阅读顺序 93.6%、拟声词召回 92.9%；后者显示说话人绑定准确率本机开源模型约 72%，云端 Flash 档 87%，旗舰档 92.5%。
3. **本机开源模型 ≈ 漫画专用模型的天花板，但没超过。** MangaParser 论文里唯一参评的开源模型 Qwen3.8-27B 做到说话人绑定准确率 71.9%–72.6%，与专用模型 MAGI v3 的 72.0% 持平；角色聚类更差（RR@80 约 40% 对 47%）。而且 27B 在本机（M4 Pro，24 GiB）放不下，能跑的 9B 档只会更低。
4. **同一模型换读法，收益比换模型大。** 把「一张图一步出结果」改成「agent 式阅读」（按需放大局部 + 结构化故事记忆 + 事后复核），Gemini 3.8 Flash 的角色聚类 RR@80 从 36.3% 升到 71.3%，说话人绑定从 74.2% 升到 87.1%；GPT 6.1 sol 一步到位就有 90.4%，说明旗舰模型把这部分能力内化了。
5. **说话人不纯是视觉问题。** EMNLP 2026 的 SSIC 方法主要靠对话上下文做全书级的身份归并，在 Manga109Dialog 上做到 74.6%，比多模态融合基线高 7 个点，画外音与分镜切换时视觉线索失效、文字上下文更管用。这给了一条省钱路线：视觉模型只负责「图上有谁、气泡指向谁」，跨页的身份统一交给文本模型。
6. **专用 OCR 模型全是文档域，对漫画不对口。** PaddleOCR-VL-1.8、GLM-OCR、MiniCPM-OCR、Unlimited-OCR（及其 2 代）、DeepSeek-OCR-2、HunyuanOCR-1.5、OvisOCR3 都按纸张版面、表格、公式训练，版面模型也是文档检测器。它们在 OmniDocBench 上分数很高，但 OvisOCR3 的通用 OCR 表显示 PaddleOCR-VL-1.6、GLM-OCR 在场景文字（OCRBench v2）上反而不如 4B 的通用模型 Qwen3.5-4B。
7. **对本项目的含义：** 本机模型适合做「隐私优先的草稿 + 人工校正」，说话人必须校正；要体验顺畅则走云端 Flash 档（Gemini 3.8 Flash，现价每百万 token $0.75/$3.75），一话成本估计在几元人民币量级（见「云端 API 与成本」的假设）。无论哪条路，人工校正 UI 都不是可选项。

## 一、开源通用 VLM（可本机运行）

基准数字取自各家模型卡的自报表格，口径不同不可跨表横比；同一张表内的数字可以比。

| 模型 | HF 创建 | 许可 | 模型卡自报的 OCR / 文档 / 定位分数 | 运行时 | 备注 |
| --- | --- | --- | --- | --- | --- |
| Qwen3.5-4B | 2026-02-27 | Apache-2.0 | OCRBench 85.0；OmniDocBench 1.5 86.2；CC-OCR 76.7；RefCOCO 88.1 | MLX、GGUF、LM Studio、Ollama、mlx-vlm | 最小可用档 |
| Qwen3.5-9B | 2026-02-27 | Apache-2.0 | OCRBench 89.2；OmniDocBench 1.5 87.7；CC-OCR 79.3；RefCOCO 89.7 | 同上 | **本机首选候选**，24 GiB 可跑 |
| Qwen3.5-35B-A3B | 2026-02-24 | Apache-2.0 | OmniDocBench 1.5 89.3；CC-OCR 80.7；RefCOCO 89.2 | 同上 | 32 GiB 以上 |
| Qwen3.6-35B-A3B | 2026-04-15 | Apache-2.0 | OmniDocBench 1.5 89.9；CC-OCR 81.9；RefCOCO 92.0 | 同上 | 同表对照 Claude Sonnet 4.5 85.8、Gemma 4-31B 80.1 |
| Qwen3.8-27B | 2026-08-05 | Apache-2.0 | OmniDocBench 1.5 91.1 | 同上 | MangaParser 唯一开源 backbone；24 GiB 放不下 |
| Qwen4-35B-A3B | 2026-12-03 | Apache-2.0 | 基准只以图片发布，本文未读 | llama.cpp、Ollama、mlx-vlm | 1M 上下文；MLX 4-bit 约 20 GB |
| Qwen3-VL-8B / 4B / 2B | 2025-09/10 | Apache-2.0 | 被 Qwen3.5 超越（模型卡原话） | 同上 | 旧线，生态仍大（8B 月下载约 219 万） |
| Gemma 4 E2B / E4B / 12B / 26B-A4B / 31B | 2026-03-11 | Apache-2.0 | OmniDocBench 1.5 平均编辑距离 0.290 / 0.181 / 0.164 / 0.149 / 0.131（越低越好） | llama.cpp、MLX、mlx-vlm | OCR 明显弱于同尺寸 Qwen；E 系与 12B 另带音频输入；模型卡列了 OCR、手写体、pointing |
| MiniCPM-V 4.6 | 2026-04-13 | Apache-2.0 | 模型卡称 OCRBench 达 Qwen3.5-2B 水平 | llama.cpp、Ollama、mlx-vlm | SigLIP2-400M + Qwen3.5-0.8B，端侧取向 |
| MiniCPM-V 4.7-35B-A3B | 2026-10-07 | Apache-2.0 | 未摘录 | 同上 | 系列首个 MoE，主打端侧 |
| Molmo3-4B / 8B | 2026-12-02 | Apache-2.0 | 未摘录（主打空间与 3D 定位） | Transformers 5.26+、vLLM、mlx-vlm | 英语为主；「指向」能力可借鉴到气泡归属 |
| Inkling 2 Mini | 2026-11-17 | Apache-2.0 | — | llama.cpp、Ollama、MLX | **排除**：模型卡明示中文「措辞截断、语言混杂」 |
| Muse Glimmer 1.5-30B | 2026-12-10 | Apache-2.0 | 1.0 版 OmniDocBench 1.5 75.8（Qwen 表） | INT4 面向 Apple M5+ 神经加速器 | Meta Superintelligence Labs；主打 agent 与编码 |

图像分辨率：Qwen3.5-4B/9B 与 Qwen3-VL-8B 的 `preprocessor_config.json` 上限为 16,777,216 像素（4096×4096），整页漫画不切图也能以原生分辨率输入。

服务器级开源模型（只能云端部署，本机不考虑）：GLM-5.3-Flash（320B 总参 / 18B 激活，MIT，GLM-5 系首个原生多模态）、GLM-5.4（2026-12-01，Loop Transformer，许可为 other）、Kimi K3 / K3.1-Pro（2.8T，Kimi K3 License，OmniDocBench 91.1）、DeepSeek V4.1-Flash-1214（MIT）。

## 二、专用 OCR 模型（文档域，与漫画不对口）

| 模型 | 发布 | 参数 / 许可 | 自报成绩 | 运行时 |
| --- | --- | --- | --- | --- |
| PaddlePaddle/PaddleOCR-VL-1.8 | 仓库 2026-08-31，技术报告 2026-12-03 | 0.9B 识别 + PP-DocLayoutV4 / Apache-2.0 | OmniDocBench v1.6 97.44，对比含 Gemini 4 Argon、GPT-6 Astra、Claude Opus 5.5、Qwen3.8-Max-0902 | Docker + NVIDIA |
| zai-org/GLM-OCR | 2026-01-30 | 0.9B / MIT | OmniDocBench V1.5 94.62；用 PP-DocLayoutV3 做版面 | vLLM、SGLang、Ollama、llama.cpp、MLX |
| openbmb/MiniCPM-OCR-1.0 | 2026-10-21 | 1.3B / Apache-2.0 | Real5-OmniDocBench 93.68；OCRBench v2 54.7；中英 | vLLM、SGLang、llama.cpp、Ollama、iOS |
| openbmb/MiniCPM-OCR-Jev | 2026-10-23 | 2B / Apache-2.0 | OCR 结果正确性判定模型（AUROC 93.6） | 同上 |
| baidu/Unlimited-OCR / -2 | 2026-06-19 / 2026-10-26 | MIT | 超长文档解析（几十到上百页） | vLLM、Docker + NVIDIA |
| tencent/HunyuanOCR-1.5 | 2026 | tencent-hunyuan-community | 文档解析、文字定位、信息抽取、图文翻译 | vLLM、llama.cpp + llama-server |
| ATH-MaaS/OvisOCR3 | 2026-10-21 | 0.8B（Qwen3.5-0.8B）/ Apache-2.0 | OmniDocBench1.6 96.74；OCRBench v2 EN/ZH 65.9/61.3 | vLLM |
| deepseek-ai/DeepSeek-OCR-2 | 2026-01-27 | Apache-2.0 | 视觉因果流，定制代码 + flash-attn | NVIDIA |

OvisOCR3 卡内的「通用 OCR」对照表值得单独记一笔（OCRBench v2 EN / ZH）：Qwen3.5-0.8B 41.5 / 43.9，Qwen3.5-2B 48.1 / 55.4，Qwen3.5-4B 54.1 / 61.0，HunyuanOCR-1.5 50.7 / 57.7，GLM-OCR 32.9 / 48.1，PaddleOCR-VL-1.6 23.8 / 30.4，OvisOCR3 65.9 / 61.3。这是 Ovis 自家表格，但方向与其他证据一致：文档专用模型在场景文字上不吃香，漫画气泡更接近场景文字。

## 三、漫画专用模型、工具与基准

### 模型

- **magi / Magiv2 / MAGI v3**（[ragavsachdeva/magi](https://github.com/ragavsachdeva/magi)，485★）：漫画专用的「角色 + 文本块 + 分格检测、阅读顺序、说话人归属、全书角色命名」，是专用模型里最强的，需 A100 级 GPU，2025-06 后没有更新。MangaParser 论文里它是被超越的基线。
- **manga-ocr**（[kha-white/manga-ocr](https://github.com/kha-white/manga-ocr)，2875★）：日语漫画整泡识别，2022 年的模型至今月下载约 18 万，是日文竖排的兜底件。
- **kimochi-mangaocr**（[hamstu/kimochi-mangaocr](https://github.com/hamstu/kimochi-mangaocr)）：manga-ocr + comic-text-detector 的 Rust/Candle 移植（CPU、Metal、CUDA），供 Tauri 应用 Kimochi 使用。许可证 GPL-3.0（检测器来自 GPL 的 comic-text-detector），与 TaleChime 的 Apache 体系不兼容，但「Tauri + Candle 做漫画 OCR」的架构可以直接参考。
- **PaddleOCR-VL-For-Manga**（[jzhang533](https://huggingface.co/jzhang533/PaddleOCR-VL-For-Manga)，2025-11）：社区在 Manga109-s + 150 万合成样本上微调，整句准确率 70%（基座 27%），只做日文。
- **ogkalu/comic-text-and-bubble-detector**（82,925 月下载）与 dmMaze/comic-text-detector：文本框 + 气泡检测，伴读高亮需要的稳定坐标靠这类检测器比靠 VLM 报框可靠。

### 工具生态

漫画翻译工具很活跃：manga-image-translator（10,846★）、BallonsTranslator（5,429★）、LinguaGacha（3,589★）、manga-translator-ui（3,481★）、comic-translate（3,058★）。它们解决的是「检测 → OCR → 擦除 → 翻译 → 嵌字」，没有一个做说话人归属或配音，与[有声漫画调研](audio-comics.md)「个人本地漫画 → 多角色听书是空白」的判断一致。新出现的小项目（如用 Gemini Vision 做语音朗读的浏览器扩展）都是玩具级。

### 基准与研究

- **Manga-OCR-Bench**（[MangaTranslate/manga-ocr-bench](https://github.com/MangaTranslate/manga-ocr-bench)）：24 张无版权合成图，日 / 韩 / 英 / 繁中，含竖排、手写、拟声词、低清扫描。注意是厂商基准，自家 API 排第一。开源结果：Qwen2.5-VL-7B-Instruct 字符错误率 13.98%、阅读顺序 93.63%、拟声词召回 92.86%；comic-text-detector + manga-ocr 14.38%、拟声词召回 20%；RapidOCR 34.22%；EasyOCR 42.58%。按语言看 Qwen2.5-VL-7B：英 6.22%、日 **29.44%**、韩 1.35%、繁中 10.43%——日文竖排是弱项。
- **MangaParser**（[arXiv 2611.34006](https://arxiv.org/abs/2611.34006)，2026-11-25）：见下一节。
- **SSIC 零样本说话人归属**（[EMNLP 2026](https://aclanthology.org/2026.emnlp-main.2632)，CyberAgent）：对话上下文驱动的全书身份归并，Manga109Dialog 74.62%，比迭代多模态融合基线高 7.02 个点。【二手】落地页未列基座模型与代码。
- **PAGE 框架**（[arXiv 2610.13840](https://arxiv.org/abs/2610.13840)）：用书面编码簿（codebook）驱动 VLM 逐页标注美漫 3,929 册与日漫 87 卷，含「谁在说话」研究，并抽样人工标注校准——评估方法可借鉴。
- **Manga109-v2026**（[arXiv 2605.21182](https://arxiv.org/abs/2605.21182)）：修订约 29,000 条对话标注，指出旧版 Manga109 有转写错误、漏标、对话与拟声词重叠、气泡欠分割五类问题。自建评测集时别直接信旧标注。
- 既有基准：MangaVQA / MangaLMM（GPT-4o、Gemini 2.5 在漫画上仍吃力，专用微调的 MangaLMM 仅 49.33%）、Re:Verse（ICCV-W 2025）、CoMix（含说话人识别任务）、MangaUB。

## 四、说话人归属：目前最硬的数字

来源：MangaParser 论文表 1，Manga109-s 87 卷、每卷抽 10 个跨页共 870 页，11,629 个角色实例、10,911 条对话—说话人标注。RR@80 是论文提出的解决率：一句台词只有在「所在说话人分组的纯度与完整度都 ≥ 80%」时才算解决，正是「能安全交给同一音色朗读」的比例。MAGI 额外拿到了真实文本框。

| Backbone 与读法 | 说话人分离 RR@80 | 说话人分离 B³F1 | 角色聚类 RR@80 | 说话人绑定准确率 | 绑定 Macro F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| MAGI v2（专用） | 24.48 | 70.06 | 45.83 | 70.91 | 66.04 |
| MAGI v3（专用） | 27.26 | 70.38 | 47.47 | 71.98 | 66.34 |
| Qwen3.8-27B，一步到位 | 31.00 | 68.64 | 38.98 | 68.02 | 62.10 |
| Qwen3.8-27B，MangaParser + 复核 | 39.04 | 72.96 | 39.94 | 72.64 | 66.70 |
| Gemini 3.5 Flash，一步到位 | 49.85 | 77.05 | 17.86 | 57.37 | 48.84 |
| Gemini 3.8 Flash，一步到位 | 59.00 | 81.73 | 36.29 | 74.20 | 68.37 |
| Gemini 3.8 Flash，MangaParser + 复核 | 77.94 | 89.67 | 71.11 | 87.06 | 83.64 |
| GPT 5.6 sol，MangaParser + 复核 | 68.91 | 86.26 | 72.47 | 86.12 | 82.33 |
| GPT 6.1 sol，一步到位 | 79.13 | 90.16 | 83.79 | 90.42 | 87.45 |
| GPT 6.1 sol，MangaParser + 复核 | 83.19 | 91.91 | 87.02 | 92.48 | 90.22 |

读法：

- 本机开源的 Qwen3.8-27B 在说话人分离上略好于 MAGI v3，绑定准确率持平，但只有约 39% 的台词落在「干净且完整」的说话人分组里，六成需要人工处理。
- Gemini 3.8 Flash 用 agent 式阅读后，87 卷中 75 卷的跨页绑定准确率 ≥ 80%；角色聚类（跨格认出同一个角色）是最难的一项，本机模型只有 40%，Gemini 3.8 Flash 71%，GPT 6.1 sol 87%。
- 同一论文的 MangaVQA 故事问答（225 题）：Gemini 3.8 Flash 直接看图 95.56%，加 MangaParser 记忆 97.33%；Qwen3.8-27B 79.56% → 82.22%。画面理解的差距比说话人小。
- 论文原话：参评的闭源 backbone 在此设定下漫画理解强于开源 Qwen3.8-27B。

方法上可迁移的三点：按需 `inspect_region` 放大局部；在线的结构化故事记忆（跨页共享角色 ID）；事后独立复核比在线复核便宜且略好。再加上 SSIC 的结论——跨页身份统一可以用纯文本上下文完成。

## 五、本机运行时与宿主现状

- **mlx-vlm**（[Neywa-Labs/mlx-vlm](https://github.com/Neywa-Labs/mlx-vlm)）：支持 Qwen3.5、Qwen3.8、Inkling 2、Gemma 4、MiniCPM-V 4.6/4.7、MiniCPM-OCR、Molmo3、DeepSeek-OCR(-2) 等；自带服务端，覆盖 chat / responses / messages 与图像端点，支持思考预算与 DFlash 投机解码。
- **llama.cpp**：视觉走 `--mmproj` / `llama-mtmd-cli`，官方预量化含 Gemma 3/4、Qwen2/2.5-VL、InternVL 2.5/3、Pixtral 12B、Llama 4 Scout；OCR 模型 PaddleOCR-VL、GLM-OCR、DeepSeek-OCR、dots.ocr、HunyuanOCR 有专门支持说明。llama-server 提供 OpenAI 兼容接口。
- **LM Studio**：lmstudio-community 已发布 Qwen3.5-9B/4B、Qwen3-VL、Gemma 4 E4B/12B、Inkling 2 Mini、Qwen4-35B-A3B 的 MLX 4-bit。
- **现成量化**：Qwen3.5-9B 的 MLX 4-bit（lmstudio-community，43.7 万月下载）、GGUF（unsloth，472 万月下载）；Qwen3-VL-8B 官方 GGUF（323 万月下载）。
- **宿主现状**：`src-tauri/src/llm` 只处理文本，支持 OpenAI Chat Completions 兼容、Anthropic、Gemini 三种协议（规格见 `openspec/specs/llm-connections/spec.md`），没有任何图像输入代码。视觉输入是新增件；最省事的接法是给 OpenAI 兼容传输加 `image_url` 内容段，本机接 mlx-vlm 或 llama-server，云端接各家。

## 六、云端 API 与成本

页面摘要，标准档，美元 / 百万 token：

| 模型 | 输入 | 缓存输入 | 输出 | 备注 |
| --- | ---: | ---: | ---: | --- |
| Gemini 3.8 Flash | 0.75 → 1.50 | 0.075 → 0.15（另计存储） | 3.75 → 7.50 | 箭头为页面标注的 2027-01 调整；有免费档；MangaParser 87% 档 |
| Gemini 3.5 Flash-Lite | 0.30 | 0.03 | 2.50 | 有免费档 |
| Gemini 4 Carbon / Neon / Helium | 4 / 3 / 1.50 | — | 20 / 15 / 7.50 | 旗舰 |
| GPT 6.1 sol | 2.00 | 0.10 | 10.00 | MangaParser 92.5% 档；长上下文（>272K）翻倍 |
| GPT 6 luna | 0.10 | 0.01 | 0.50 | 低价档，漫画能力未评 |
| GPT 5.6 sol | 5.00 | 0.50 | 30.00 | |
| GLM-5.3-Flash | 0.15 | 0.03 | 0.50 | 原生多模态，漫画能力未评 |
| GLM-5.4 / 5.3 | 1.40 | 0.26 | 4.40 | 模型卡未强调视觉 |
| GLM-4.6V / GLM-OCR | 0.30 / 0.03 | 0.05 / — | 0.90 / 0.03 | GLM-4.6V-Flash 免费；旧 VL 线 |

Kimi K3.2 Flash、K3.1 Pro、K3 在售（K2 系列 2026-12 下线），视觉接口价格【未查到】；阿里云百炼的 Qwen4-Max、Qwen3.8、3.7、3.6、3.5 各系与 qwen3-vl-plus 都支持图像输入，价格在百炼控制台【未查到】。

成本粗估（假设未经验证）：按每页图片折算约 3,000 输入 token；一话 20 页。「一步到位」每页约 3,000 图 + 1,000 提示 + 2,000 输出，一话约 12 万 token，Gemini 3.8 Flash 约 $0.2；agent 式阅读按每个跨页 3–8 万 token 估，一话 10 个跨页约 30–80 万 token，约 $0.5–1.2（几元人民币）。真实用量要在 spike 里量。

## 七、建议

1. **spike 的模型组合**：云端用 Gemini 3.8 Flash 走 MangaParser 式读法（局部放大 + 故事记忆 + 复核），本机用 Qwen3.5-9B（MLX 4-bit，经 mlx-vlm 的 OpenAI 兼容服务端）做一步到位对照。同一话两路跑，量三件事：台词转写错误、说话人绑定准确率、人工校正一话要几分钟。
2. **管线分层**：检测器给气泡坐标（伴读高亮靠它），VLM 做转写 + 局部画面理解 + 气泡指向，文本模型（可以是现有的文本 LLM 连接）做全书级的说话人身份归并，人工校正兜底。这比把所有事压给一次 VLM 调用更稳，也更符合「确定性工作流优先于工具循环」的既有原则——agent 循环只留给放大局部这一件事。
3. **日文竖排要单独测**：现有证据里 Qwen2.5-VL-7B 的日文错误率 29%，Qwen3.5 没有公开数字；日漫源可能要保留 manga-ocr 兜底。
4. **评测集自建**：旧 Manga109 标注有已知问题，Manga-OCR-Bench 只有 24 张合成图。用自己真实在看的 1–2 话手工标注，比追公开榜更说明问题。
5. **不采用**：文档 OCR 专用模型（域不对）、Inkling 2 Mini（中文差）、kimochi-mangaocr（GPL，仅日文；只作架构参考）。

## 未验证边界

- 所有数字都是公开自报或论文数字，没有一项在本仓库环境复现；Qwen3.5-9B 在漫画上的表现、本机速度、mlx-vlm 服务端的图像接口行为都未测。
- MangaParser 的 Qwen3.8-27B 需要 80 GB 级 GPU 环境跑 agent 循环，其结论不能直接推到 9B。
- 云端方案的隐私边界（私人漫画页面上传）与既有的「私有正文不离开本机」约束冲突，需要用户在连接设置里明确授权，本文未展开。
- 伴读式与广播剧式的取舍、可听性、拟声词策略仍由[有声漫画调研](audio-comics.md)的 spike 回答，本文不改变。

## 来源

- 模型卡与配置：[Qwen3.5-9B](https://huggingface.co/Qwen/Qwen3.5-9B)、[Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B)、[Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B)、[Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B)、[Gemma 4](https://huggingface.co/google/gemma-4-E4B-it)、[GLM-5.3-Flash](https://huggingface.co/zai-org/GLM-5.3-Flash)、[GLM-5.4](https://huggingface.co/zai-org/GLM-5.4)、[Kimi K3](https://huggingface.co/moonshotai/Kimi-K3)、[DeepSeek-V4.1-Flash-1214](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214)、[MiniCPM-V 4.6](https://huggingface.co/openbmb/MiniCPM-V-4.6)、[Molmo3-8B](https://huggingface.co/allenai/Molmo3-8B)、[Inkling 2 Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini)、[Muse Glimmer 1.5](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B)
- OCR：[PaddleOCR-VL-1.8](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.8)、[GLM-OCR](https://huggingface.co/zai-org/GLM-OCR)、[MiniCPM-OCR-1.0](https://huggingface.co/openbmb/MiniCPM-OCR-1.0)、[Unlimited-OCR-2](https://huggingface.co/baidu/Unlimited-OCR-2)、[OvisOCR3](https://huggingface.co/ATH-MaaS/OvisOCR3)、[DeepSeek-OCR-2](https://huggingface.co/deepseek-ai/DeepSeek-OCR-2)、[HunyuanOCR](https://huggingface.co/tencent/HunyuanOCR)
- 论文：[MangaParser](https://arxiv.org/abs/2611.34006)、[SSIC](https://aclanthology.org/2026.emnlp-main.2632)、[PAGE](https://arxiv.org/abs/2610.13840)、[Manga109-v2026](https://arxiv.org/abs/2605.21182)、[ManGo](https://arxiv.org/abs/2608.29865)、[MangaVQA / MangaLMM](https://arxiv.org/abs/2505.20298)、[Tails Tell Tales](https://arxiv.org/abs/2408.00298)
- 基准与运行时：[Manga-OCR-Bench](https://github.com/MangaTranslate/manga-ocr-bench)、[llama.cpp multimodal](https://github.com/ggml-org/llama.cpp/blob/master/docs/multimodal.md)、[mlx-vlm](https://github.com/Neywa-Labs/mlx-vlm)
- 定价：[Gemini](https://aistudio.google.com/docs/pricing)、[OpenAI](https://developers.openai.com/api/docs/pricing)、[智谱](https://docs.z.ai/guides/overview/pricing)、[阿里云百炼视觉](https://help.aliyun.com/zh/model-studio/vision)

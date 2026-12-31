# 国内模型平台的权重覆盖与文件一致性

2026-12-31，macOS 实测。TaleTwill 本地开发版基于 `77f6c265`，TaleChime 基于 `bef8c01`。以下为选源前的调查快照。后续开发版已按[来源决策](../decisions/download-sources.md)接入三家平台，[实测记录](../../desktop-studio/model-progress-validation.md)单列运行结果。各平台、网络和访问策略可能变化。

[逐文件验证表](domestic-model-weights.csv)列出原仓库、原始提交、相对路径、字节数、完整 SHA-256、各平台固定提交及检查级别。空白表示未验证或本次未找到相同文件。GitCode 与魔乐沿用清单文件名。表中所有版本均应视为当日取样，产品仍以 SDK 和宿主清单为准。

## 范围和结果

**优先考虑魔搭，GitCode 补齐默认 VoxCPM2 Q8。** 两个平台合计能直接取回 29 条权重路径，每条都至少从一个平台下载整文件并核对通过。按 SHA-256 去重后是 25/41 份权重，50,877,546,860 / 61,665,799,244 字节，占 82.5%。只算魔搭为 76.7%。再计入须解包的 WeTTS Baker 达到 83.2%。这些比例表示现有清单的权重字节覆盖，不代表模型安装成功率或用户平均流量。

| 平台 | 直取权重路径 | 其中整文件通过 | 另有分段通过 | 实测文件主机 |
| --- | ---: | ---: | ---: | --- |
| 魔搭 ModelScope | 27 | 27 | 0 | `cdn-lfs-cn-1.modelscope.cn` |
| GitCode / AtomGit | 24 | 3 | 21 | `lfs-ai-cdn.gitcode.com` |
| 魔乐 Modelers | 14 | 3 | 11 | `cdn.modelers.cn` |

三行不能相加。GitCode 整文件为 VoxCPM2 Q8 两份和 Nano 编码器，魔乐整文件为 Nano 主模型、Nano 编码器、CosyVoice3 的 campplus。其余已通过分段的对象均在魔搭完成了整文件核验。不同终端域名可作为备选，不保证底层网络或故障完全隔离。

下表按模型归组。共 45 条原始权重路径，五款 Qwen3-TTS 都引用相同的语音分词器，按内容只算一份。下表的“匹配”包含按原清单取回并校验过的配套文件。

| 模型 | 魔搭可用权重 | GitCode | 魔乐 | 影响本机使用的其余文件 |
| --- | --- | --- | --- | --- |
| Qwen3-TTS 0.6B 和 1.7B 的 Base、CustomVoice，1.7B VoiceDesign | 5 份主权重和 5 条语音分词器路径 | 10 条 | 未确认 | 魔搭每款 8 个清单文件均匹配。分词器五份相同 |
| MOSS Nano | 主模型、Nano 编码器 | 2 条 | 2 条 | 魔搭 6 个清单文件均匹配 |
| MOSS Realtime、MOSS 音色设计 | 两份主权重、共享音频编码器的两个分片 | 4 条 | 4 条 | 魔搭三个仓库分别有 4 个清单文件匹配。编码器只计一次 |
| OmniVoice | 主权重、音频分词器 | 2 条 | 2 条 | 魔搭匹配 9/10。GitCode 同名仓库和 hf-mirror.net 均验过剩余的 1,519 字节 `audio_tokenizer/.gitattributes` |
| VoxCPM2 原始 BF16 | 主权重、`audiovae.pth` | 2 条 | 2 条 | 魔搭 4 个文件均匹配。此版本是否可用取决于编译设备 |
| VoxCPM2 默认 Q8 | 未确认 | 两份 GGUF | 未确认 | 两份文件就是该版本的完整清单 |
| Qwen3-ASR 0.6B | `-hf` 版主权重 | 1 条 | 未确认 | 魔搭 4 个文件均匹配 |
| SenseVoiceSmall INT8 | `model.int8.onnx` | 未确认 | 未确认 | 魔搭另有相同的 `tokens.txt`。剩余的 71 字节 `LICENSE` 已从 hf-mirror.net 验过 |
| CosyVoice3 | `campplus.onnx`、`speech_tokenizer_v3.onnx` | 未确认 | 同两份 | 共 997,754,926 字节。Candle 的 llm、flow 和本项目 hift 未找到相同的独立来源 |
| IndexTTS 2.5 | w2v-BERT 2.0 和情绪模型 | 仅情绪模型 | 同魔搭 | 另有 8 份匹配的辅助文件。运行时转换的 6 份权重依赖原清单 |
| Kokoro 中文 | g2pW | 未计 | 未确认 | 魔搭另有 100 份声线张量，合计 52,232,000 字节，逐份整文件通过。当前主权重经过转换 |
| WeTTS Baker | 归档内 `final.onnx` | 未确认 | 未确认 | 同一归档内的词表也匹配。需要解包，单列计算 |
| Bandit v2、说话人年龄和性别、ECAPA、情绪分类 RoBERTa | 未确认 | 未确认 | 未确认 | 保持原下载方式。AISHELL-3 中心是配套 JSON，不计为权重 |

### 不能只看名称的实例

- [Qwen3-ASR-0.6B-hf](https://modelscope.cn/models/Qwen/Qwen3-ASR-0.6B-hf) 的权重是 1,564,928,088 字节，摘要以 `d3f212dd` 开头。[不带 -hf 的版本](https://modelscope.cn/models/Qwen/Qwen3-ASR-0.6B) 元数据为 1,876,091,704 字节和 `79d6cbd4`。
- [Kokoro MLX](https://modelscope.cn/models/1038lab/Kokoro-82M-zh-MLX) 的 `model.safetensors` 为 327,115,152 字节，匹配导出输入。运行时要求的是 327,178,648 字节和 `41ed7fe2`。
- [ChengHee 的 VoxCPM2 GGUF](https://modelscope.cn/models/ChengHee/voxcpm2-gguf) 中的 `base_lm_q8_0.gguf` 为 1,565,469,408 字节。当前需要 1,727,309,920 字节和 `0113177a`，另需声学文件。两份在 [GitCode 上的原仓镜像](https://ai.gitcode.com/hf_mirrors/DennisHuang648/VoxCPM2-GGUF) 均有对应对象。
- [Fun-CosyVoice3](https://modelscope.cn/models/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) 和 [IndexTTS 2.5](https://modelscope.cn/models/IndexTeam/IndexTTS-2.5) 中的原始 PyTorch 文件无法直接替代当前清单中的 safetensors。只用清单已经确认的内容。

## 复核方法

范围来自 TaleChime 的 `crates/talechime-backends/src/resources.rs` 中完整性测试列出的 14 份清单、`crates/moss-tts/assets` 的 3 份清单、SDK 的 Bandit，以及[宿主辅助模型](../../../src-tauri/src/engine/catalog.rs)、[情绪模型](../../../crates/emotion/src/files.rs)、[声线分析](../../../src-tauri/src/engine/voice_models.rs)、[ECAPA](../../../src-tauri/src/engine/voice_models/ecapa.rs)和[断句](../../../src-tauri/src/prosody.rs)。计入网络、编码器和声学模型，Kokoro 的 100 份声线张量单列。配置、词表、词典、许可、官方音色包、CUDA 运行库和用户自配模型不进入权重分母。

1. 魔搭按 [revisions](https://modelscope.cn/api/v1/models/Qwen/Qwen3-TTS-12Hz-0.6B-Base/revisions) 获取仓库提交，再按 [repo/files](https://modelscope.cn/api/v1/models/Qwen/Qwen3-TTS-12Hz-0.6B-Base/repo/files?Revision=fda1995a3162ad0488393cc366b82ca59c91c08e&Recursive=true) 检查固定版本的路径、大小与 SHA-256。匿名 GET 使用 `https://modelscope.cn/models/{repo}/resolve/{commit}/{path}`。注意 OpenMOSS 的组织名为 `openmoss`，SenseVoice 选用 [burgess123 的 ONNX 仓库](https://modelscope.cn/models/burgess123/sherpa-onnx-SenseVoice-Small-onnx)，g2pW 选用 [pengzhendong/g2pw](https://modelscope.cn/models/pengzhendong/g2pw) 的 `G2PWModel/g2pw.onnx`。
2. GitCode 和魔乐匿名获取各自 Git 提交的 LFS 指针，检查 `oid sha256` 和 `size`。GitCode 通过 `https://gitcode.com/hf_mirrors/{repo}.git/info/lfs/objects/batch` 申请 download 操作并使用当次下载地址。魔乐通过 `https://modelers.cn/api/v1/file/{repo}/{commit}/media/{path}` 读取。平台提交与 HF 可以不同。没有保存签名地址。
3. “分段”同时要求完整摘要元数据匹配、非零偏移读取返回 206、Content-Range 与文件总长度正确，以及从第 8 MiB 处取 64 KiB 与 HF 固定文件的同段摘要相同。“整文件”还要求匿名下载完整内容，独立计算字节数和 SHA-256。分段证据不能替代整文件验证。对现有 hf-mirror.net 直接用 HF 固定路径补测。“仅样本”表示非零偏移范围与官方一致，未验证整文件。
4. [WeNet 数据集](https://modelscope.cn/datasets/wenet/wetts_pretrained_models) 中的 `baker_bert_onnx.tar.gz` 为 411,903,544 字节，实算 SHA-256 为 `dab68ea5a92bb0b07ad782e7b65aec9afe09c313f4a30a67cc7f0eb298221b9d`。只在临时文件中按成员读取，`final.onnx` 和 `vocab.txt` 分别与宿主清单的 430,523,860、109,540 字节及完整摘要相符。表中的归档提交是魔搭文件树中的文件版本。
5. 另对 Nano 音频编码器从魔搭取前 4,194,304 字节，从 GitCode 取剩余 83,728,264 字节。两段均为 206，依次计算得到 `34d9880d805eecb21bde975202b1c256dbd0eb98c8680b9d3aeffd2bc6ac2f67`，与完整清单相符。此项验证文件可拼接，尚未验证应用内跨平台切换。

## 调查后的接入决定

魔搭有最高的直接覆盖率。GitCode 增加两个 Q8 文件，共 3,552,406,272 字节。魔乐暂未增加独有权重，可作为备用候选。开发版对命中固定清单的权重并发核验候选样本，先通过者下载，其他文件沿用用户选择的源。GitCode 通过 Git LFS 解析。暂不引入 WeTTS 归档解包逻辑。

对上述三个平台未覆盖的 16 条直取路径，另测了现有 hf-mirror.net。8 条整文件校验通过，8 条仅确认非零偏移内容与官方一致（表中“仅样本”）。这些补测未计入上方平台覆盖率。

现有地址输入框采用单一 Hub 路径约定。魔搭样本的 HEAD 有 X-Linked-Etag，缺少 X-Repo-Commit，GET 通过 302 跳转。魔乐使用 303，GitCode 需先解析 LFS 对象。不能直接把平台首页加入现有地址表。开发版只为明确匹配的文件记录平台、仓库、提交与文件路径。保持原清单、缓存身份、下载确认和最终摘要校验。平台适配器仅允许相应的 HTTPS 文件主机，不放宽普通自定义地址的跨域限制。

[模力方舟的 HF 兼容接口](https://moark.com/docs/products/models/download) 对 8 个仓库样本的固定提交和 main 各测一次，共 16 次返回 502。始智 AI 的 `www.wisemodel.cn` 同名 Git 路径等 28 个匿名探测均为 401。这些结果仅限当时线路和路径，不能据此断言平台没有这些模型。

调查阶段未部署服务器、上传权重、修改下载策略或验证推理、限流、长期免费额度和各运营商速度。公开文件可匿名读取不代表获得再分发授权。旧版通用镜像探测仍适用于 [Hub 入口选择](../decisions/download-sources.md)，平台专用路径按文件独立验证。

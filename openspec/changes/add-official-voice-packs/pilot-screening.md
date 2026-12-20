# 2026-12-19 中文四声试样筛选与两章验收

**结论**　两套设计均可在本机用 Qwen 1.7B Base 完成两章，工程对照采用双方第 3 轮。保留三轮和 D1 补样供盲听。2026-12-19 已将四声试样整合进[32 个位置的匿名选声](candidate-round.md)，候选全部就绪，待独立听评。AI 辅助初听和单引擎回读都不能代替两名独立听评者。所有组合仍待人工判断，评分、来源凭据和正式入选项均未填写。没有把这些测量写入正式推荐评分。

## 材料与固定条件

macOS 26.6.2，Apple M4 Pro，24 GiB，CastGlean 开发版、TaleChime `0812961`，debug，合成使用 Metal。模型在明确同意后补齐到本机 Hub 缓存，按 TaleChime 清单核对文件长度和 SHA-256。设计、克隆和识别在本机运行。没有导入用户库、读取私人正文、上传音频或切换客户端快照。

| 用途 | 模型 | 权重修订 | 文件数及总字节 |
| --- | --- | --- | ---: |
| Q 组设计 | Qwen 1.7B VoiceDesign | `5ecdb67327fd37bb2e042aab12ff7391903235d3` | 8 / 4,520,158,662 |
| V 组设计 | VoxCPM 2B Q8 | `169f64d8b98bbaab1761e4ca3a83e6af653456cc` | 2 / 3,552,406,272 |
| 主克隆 | Qwen 1.7B Base | `fd4b254389122332181a7c3db7f27e918eec64e3` | 8 / 4,544,169,927 |
| 辅助回读 | SenseVoiceSmall INT8 | `2365baeacb507f821a0c8120fcee3d484dba7a07` | 3 / 239,549,806 |

[四声设计和逐字稿](../../../tools/voice-benchmark/pilot.json)用原创公开短句，SHA-256 为 `3703d954ee26c91dbe953a23dbfd6ad7001bf4c152aa0497573ff3ee402bcfce`。两组同一位置同轮使用同一个种子。a、b、c 基数分别为 4137、6721、8953，依 N1、N2、D1、D2 增加 0、10000、20000、30000。D1 增补 d，种子 29827。其余采用引擎默认参数。不同模型的种子不保证声音相似。固定原声和逐字稿后才做交叉合成，不通过修改逐字稿掩盖疑点。

Q 组为 24 kHz PCM16，V 组为 48 kHz float32，转换为同采样率 PCM16，不裁剪、不做响度处理。下表每格为秒数和固定参考 WAV 的 SHA-256 前 12 位。私有制作单另留原文件、固定 WAV 和四种克隆的完整摘要。表内短摘要只供查找。

| 声音 | a | b | c | d |
| --- | --- | --- | --- | --- |
| Q · 远川 N1 | 6.56 / 3e9e539266f9 | 7.28 / 1c8f4eba6c9a | 6.88 / eb2681f16c6e | |
| V · 远川 N1 | 6.08 / 965940147770 | 6.40 / bb5637ec5911 | 6.56 / 8ff18afcfd30 | |
| Q · 晴汀 N2 | 6.00 / b295430f043b | 6.16 / 34897ff6a40b | 6.72 / 250f169e2680 | |
| V · 晴汀 N2 | 6.08 / 79f8aa1caa6d | 7.68 / ecb04c641cf3 | 6.40 / 9dab1fa5dca2 | |
| Q · 时栩 D1 | 4.88 / 57b242fa34d0 | 4.24 / 7d04ae0f53b1 | 4.48 / be7e49d7bdc5 | 4.88 / a9b76abb2e3a |
| V · 时栩 D1 | 4.48 / 6cc9549a3d48 | 5.12 / 74b424daf416 | 4.96 / 4762f44d419f | 4.96 / 8f98e53aa574 |
| Q · 小榆 D2 | 7.12 / 43450634e130 | 5.76 / f36c4675838d | 7.44 / 6633f8e301d6 | |
| V · 小榆 D2 | 5.76 / 0eeadf42e51c | 5.12 / df9caf9cc9b0 | 6.24 / 3cb77514806b | |

## 逐声筛选

先检查格式、时长、峰值、非静音、摘要唯一性和设计参数。再对照输入稿听固定参考、短对白、数字人名、长旁白和情绪转折，保留读音或身份存疑的样本。以下为 AI 辅助初听的复核线索，供制作人员听后解盲时查看，不作为公开说明。

| 声音 | 复听重点与处理 |
| --- | --- |
| 远川 · 成熟男旁白 | Q-a 与 Q-c 均沉稳，声音接近，Q-b 更柔。V-a 偏轻，有气声，V-b 检查底噪，V-c 断句较重。对照两章开头的停顿和男对白的区分度。 |
| 晴汀 · 成熟女旁白 | Q-a 与 Q-b 相近，Q-c 在「窗台」后换气较明显，长旁白检查气口。V-a 复听底噪，V-b 声音响、语速较慢，V-c 数字句末有气声。 |
| 时栩 · 青年男对白 | 两组 a 的「收好」均被回读为「说好」，暂缓采用。Q-b 语速快，Q-c 停顿稍长，Q-d 复核「收好」。V-a 短促，和男旁白辨识有风险，V-b 有气声，V-c 较稳，V-d 同一疑点重现。 |
| 小榆 · 青年女对白 | Q-a、Q-c 复听「你看」「认得我」后频繁吸气，Q-b 较紧凑。V-a 偏稚嫩、疑有底噪，V-b 短促，V-c 声音偏轻。两章需比较部分词尾和响度差。 |

主批 24 条参考均通过自动技术检查，Q 组设计耗时 139.85 秒，音频 73.52 秒，RMS 为 −27.39 至 −16.16 dBFS。V 组耗时 313.37 秒，音频 70.88 秒，RMS 为 −32.41 至 −12.88 dBFS。盲听页可切换音量匹配，原件保持不变。

## Qwen 1.7B Base 固定对照

固定 `backend-owned-text-v2:fd4b254389122332181a7c3db7f27e918eec64e3:official-backend-text-v3` 和种子 3279，逐参考用[四种同稿](../../../tools/voice-benchmark/paired.py)克隆。所有稿均不同于参考。情绪转折是一条含多句的请求。主批 96/96 通过格式、时长与波形检查，合计 424.29 秒音频。进程耗时 448.18 秒，含加载 6.84 秒。补样另有 8/8 完成。RTF 按推理时间总和除以音频时长总和计算，存在其他本机负载，不能解读为音质差异或设备承诺。

| 设计来源 | 克隆条数 | 音频秒数 | 推理秒数 | RTF |
| --- | ---: | ---: | ---: | ---: |
| Q | 48 | 215.06 | 220.47 | 1.025 |
| V | 48 | 209.23 | 216.03 | 1.032 |

主批和补样 `comparisons/results.json` 的 SHA-256 分别为 `6d254d322895584311df29a12a88e5332ab0348fbeb5af2c9c0ee4c1ac4f9e94` 和 `48e78e21edd9da3e8dd9b5a7e8a7d75d1d6a10e01bfdcbb30813419583bf7192`。复验会从本地原声、参数、脚本及日志重新计算，批次变更后重新盲听。

## VoxCPM 2B Q8 复用同一批参考

在 Metal 上保持 26 份参考、逐字稿、四稿和种子不变，换用 `backend-owned-text-v2:169f64d8b98bbaab1761e4ca3a83e6af653456cc-candle-v1:official-backend-text-v3`。主批 96 条全部通过技术检查，进程耗时 490.57 秒，含加载 24.81 秒。补样 8 条另用 51.18 秒。下表仅统计主批，Q、V 表示设计来源。

| 设计来源 | 克隆条数 | 音频秒数 | 推理秒数 | RTF |
| --- | ---: | ---: | ---: | ---: |
| Q | 48 | 230.92 | 234.21 | 1.014 |
| V | 48 | 228.18 | 219.74 | 0.963 |

主批和补样 `comparisons-voxcpm/results.json` 的 SHA-256 分别为 `3c81549f25346af75c3e59a9cb4618a57e9aab71fd2a28df9ff911c6c7ff488c` 和 `e50448d81667eb62f5bac37fc885b2f850bfd88f79293b48bf4b394c843b37d2`。两条克隆路径共 208 段，按同一参考和同一稿组成 104 对。两边取较高的复听优先级后，4 对重点、47 对仅列明同音字、53 对一致。仅作为复听顺序，不能据此决定音质和兼容矩阵。

## 干净工程和新进程

每轮各建两个临时工程。[宿主试验](../../../src-tauri/src/chapter_audio/execution/tests/library_chapters.rs)用原始录音和逐字稿在另一库制作四个 v3 包，导入空的 `voices-v3` 库，核对重试全部 AlreadyPresent、身份和字节。按与出场不同的顺序提供四个已允许使用的角色，限定可用组合为 Qwen Base Metal。用真实冻结输入与建议请求体核对四个角色的首选，验证自动提交的实际绑定和组合。第一章前逐声合成同稿试听。第一章按 N1、D1、D2、N2 生成，第二章交换对话顺序。第二章由独立测试进程在 `HF_HUB_OFFLINE=1` 且移除试样输入目录变量后重开工程。真实检查来源、预检、生成、采用并恢复历史媒体。

下表取本轮最终宿主测试程序复跑结果。计时包括不同程度的同机编译和磁盘负载，合计包含载入、切换进程和复核，不宜作为不同设计引擎的速度排名。六组实际合成都使用同一个 Base 模型。

| 设计组及轮次 | 第一章预检 s | 四声试听 s | 第一章合成采用 s | 第二章预检 s | 第二章合成采用 s | 进程合计 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Q-a | 2.32 | 19.14 | 17.82 | 2.39 | 18.29 | 66.77 |
| V-a | 2.50 | 18.04 | 16.54 | 2.42 | 17.20 | 65.24 |
| Q-b | 2.14 | 17.73 | 16.10 | 2.24 | 18.36 | 62.89 |
| V-b | 2.36 | 18.78 | 17.81 | 2.45 | 18.25 | 68.50 |
| Q-c | 2.50 | 32.08 | 17.70 | 2.36 | 28.75 | 94.82 |
| V-c | 2.65 | 21.05 | 18.57 | 2.55 | 18.41 | 73.01 |

- 6 个工程，24 个首选与自动绑定一致，24 份工程试听与独立克隆短句等长，PCM 最大差均为 1 个量化单位。两个写出路径分别使用截断和四舍五入。已采用 48 段，恢复后全部 24 个首章媒体 ID 及字节保持不变。三轮 72 个单元 WAV 及 12 份连听文件与重构前逐字节一致。按原始文件摘要、转写和差异重算结果校验了下节七批已有回读记录，未重复识别相同音频。连听文件仅在相邻分段间插入 300 ms 静音。
- Q-a 男旁白与男对白较易区分。V-a 的「末班船还没走吧」只有 990 ms，初听内容完整但很急。工程短段独立量时，保留正式参考和试听至少 1 秒的门槛。Q-b 女对白换气较明显，V-b 两章对白节奏紧凑。Q-c 和 V-c 的「岸上」都能辨出，V-c 女对白明显偏轻，Q-c 女对白句首有吸气。选择 c 做本机导入对照，便于复核相同轮次，未按听感定胜负。
- 角色、公开短句、归属、可用角色和许可范围是试验输入，未请求在线 LLM。这六个工程覆盖 Rust 宿主、SQLite、导入和本机推理。[原生窗口两章](../../../docs/desktop-studio/chapter-audio-validation.md)另测，未测物理断网、系统重启、Windows、CUDA 或正式目录安装。手动导入用的 8 个私有试样采用独立的 `trial-` 身份。分别在临时库做整组、单声、重复导入和字节比对，8 份无授权的制作单均被正式构建入口的素材检查拒绝。

## 本机回读

[SenseVoice 辅助回读](../../../tools/voice-benchmark/readback.py)关闭逆文本归一化，按每批最多 16 条离线识别。去标点和空白比对，标记增删替换、时间车次差异和额外出现的连续四个参考字。仅将「她→他、它→他、舟→州、舟→周」四种单字替换另列。未用识别结果改写逐字稿。

| 批次 | 条数 | 一致 | 仅列明的同音字 | 重点复听 | 耗时 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 主批参考及四稿 + a 轮工程 | 144 | 91 | 49 | 4 | 52.41 |
| b 轮工程新增 | 24 | 21 | 2 | 1 | 5.48 |
| c 轮工程新增 | 24 | 22 | 1 | 1 | 5.45 |
| D1-d 补样参考及四稿 | 10 | 5 | 4 | 1 | 3.62 |
| 参考、Qwen 克隆与工程小计 | 202 | 139 | 56 | 7 | 66.96 |
| VoxCPM 主批克隆 | 96 | 49 | 45 | 2 | 39.12 |
| VoxCPM 补样克隆 | 8 | 4 | 3 | 1 | 3.10 |
| [四模型预置基线](benchmark.md) | 20 | 11 | 7 | 2 | 9.98 |
| 全部 | 326 | 203 | 111 | 12 | 119.16 |

326 条的 WAV 摘要互异。56 条数字人名合成中时间及车次均匹配。无空识别、单独删除或连续四字串入提示。替换仍可能掩盖漏字。以下为复听线索，不能当作确定错误。

- Q、V 两组 D1-a 与 V 组 D1-d 参考的「收好」被识别为「说好」。保留原文，待两人复核。Q 组 D1-d 回读为「收好」。
- Q 组 D1-a 情绪稿「她低声问」被识别为「他低一声问」。慢放未能确定是否多发一字。
- V-a 的「还早」被识别为「海藻」，Q-b 的「岸上」被识别为「爱上」，Q-c 的「林舟」被识别为「临州」。末例同音，谨慎保留双字替换。需结合整章确认。

- VoxCPM 克隆中，取自 Q 组的 N1-b、D1-c、D1-d 情绪稿也出现「他低一声问」。跨引擎的相同提示可能与回读模型有关，需逐条重听。
- 预置中有一条相同的情绪稿提示，另有一条 VoxCPM 短对白句尾疑有额外发声。详见[五句对照](benchmark.md)。

## 同性别混排辨声

用两组第 3 轮的八个试样，在两个克隆模型上各作男女两组。每组混排同一性别旁白与对白的两种设计，模型、角色名、设计来源和答案均不写入听评页。四位先各读同一句时间车次稿，再交错播放每位的短句和情绪稿。答题时选最像的字母或「分不清」。4 组共 16 条样音、32 题，均复用已核验的克隆音频，不重复计入回读总数。

`recognition.py` 在私有源目录保留每轮的题序与解盲表。`compare` 拒绝同代号、跨批次、缺题和错序。两人有任一人选错或分不清，报告标出对应声音与误认对象，交制作人复听。该试验只覆盖本轮八个试样，选样更换后要按最终组合复做，不自动生成通过项。浏览器测试仅使用一项临时未完成回答，未进入评分。

## 复跑与交接

在仓库根目录，使用兼容的 macOS debug 依赖和同级 TaleChime。保留挂载的共享缓存，所有生成目录在仓库外。若缓存不齐，只有已确认下载对应资源时才运行单独的准备命令。`prepare-design` 与 `prepare-readback` 不属于离线试听步骤。

```bash
umask 077
tool="$PWD/tools/voice-benchmark"
out=$(mktemp -d)
bash "$tool/build.sh" "$out"
bash "$tool/readback-build.sh" "$out"
# 仅在同意后且缓存缺失时，分别在私有目录准备对应资源
# (cd "$out" && ./bench prepare-design qwen-voicedesign metal)
# "$out/prepare-readback" "$HOME/.cache/huggingface/hub"
mkdir -m 700 "$out/reserve"
ln "$out/bench" "$out/reserve/bench"
for engine in qwen-voicedesign voxcpm; do
  python3 -B "$tool/pilot.py" "$out" "$engine"
  python3 -B "$tool/pilot.py" "$out/reserve" "$engine" --reserve D1
done
for batch in "$out" "$out/reserve"; do
  python3 -B "$tool/paired.py" "$batch"
  python3 -B "$tool/blind.py" page "$batch" "$batch/listening"
  python3 -B "$tool/paired.py" "$batch" --clone voxcpm
  python3 -B "$tool/blind.py" page "$batch" "$batch/alternate" --clone voxcpm
  python3 -B "$tool/readback.py" "$batch" "$batch/readback-voxcpm.json" \
    --reader "$out/asr-build/debug/examples/sensevoice_aux_readback" --clone voxcpm
done
for round in a b c; do
  python3 -B "$tool/trial.py" "$out" "$out/host-process-$round" --take "$round"
done
python3 -B "$tool/readback.py" "$out" "$out/readback.json" --host "$out/host-process-a"
for round in b c; do
  python3 -B "$tool/readback.py" "$out" "$out/readback-$round.json" \
    --host "$out/host-process-$round" --host-only
done
python3 -B "$tool/readback.py" "$out/reserve" "$out/reserve/readback.json" \
  --reader "$out/asr-build/debug/examples/sensevoice_aux_readback"
python3 -B "$tool/inspection.py" "$out" "$out/readback.json" "$out/inspection" \
  --host "$out/host-process-a" --extra-host "$out/readback-b.json" "$out/host-process-b" \
  --extra-host "$out/readback-c.json" "$out/host-process-c" --reserve "$out/reserve"
python3 -B "$tool/inspection.py" "$out" "$out/readback.json" "$out/clone-review" \
  --host "$out/host-process-a" --compare --reserve "$out/reserve"
python3 -B "$tool/recognition.py" page "$out" "$out/recognition" --take c
# 收齐两人独立混排回答后，制作人另行执行
# python3 -B "$tool/recognition.py" compare "$out" first.json second.json --take c
python3 -B "$tool/draft.py" "$out" "$out/host-process-c" "$out/local-trials" \
  --reserve "$out/reserve" --include-voxcpm
pnpm exec node "$tool/test_listening.mjs" "$out/listening/index.html"
pnpm exec node "$tool/test_inspection.mjs" "$out/inspection/index.html"
pnpm exec node "$tool/test_recognition.mjs" "$out/recognition/index.html"
```

听评者先使用同一批次的离线匿名页面，各自保存结果。先比较短句与参考，再辨认未知数字句的声音，选择后才能对照两侧数字稿。记录自然度、身份稳定性和角色适配，以及问题句和时间位置。制作人另存私有解盲表 `blind.json`、`blind-voxcpm.json` 和冻结源。每种克隆路径的主批与补样各自收齐两人完整表后，分别运行 `python3 -B "$tool/blind.py" compare "$batch" first.json second.json`，VoxCPM 追加 `--clone voxcpm`。同一对候选的辨识不能替代最终组合跨角色、跨组的混排辨识。任何疑点按[制作要求](production.md)复查，禁止将汇总或试样包直接当成发行批准。

## 四声试验的离线听评工作单

此处保留四声小样和预置模型的专项评测方法。首轮统一按[全量候选交接](candidate-round.md)操作，不要求听评者来回切换两套入口。

在同一台机器上使用[听评工作单](../../../tools/voice-benchmark/listening_set.py)，把四个预置模型、两条克隆路径的主批与补样以及第 3 轮混排放入六个匿名页面。两位评审使用同一目录，每人固定一个代号。各页可以导入自己上次导出的 JSON。首页可一次选择自己的六份最新记录，核对代号、批次、素材摘要和进度，全部完成后可合并导出一份。关闭首页后不保留回答，请各自留存原始记录。不要在盲听前打开制作目录、回读页或含来源的对照材料。

```bash
# models 是按 benchmark.md 生成的四模型目录，out 是主批私有目录
python3 -B "$tool/listening_set.py" page "$out" "$models" "$out/reviewer-pages"
pnpm exec node "$tool/test_listening_set.mjs" "$out/reviewer-pages/index.html"
# 私有目录仅放两人的两份合并 JSON，或两人共 12 份分批最终 JSON，顺序不限，不能混用
python3 -B "$tool/listening_set.py" compare "$out" "$models" "$reviews"/*.json
```

生成目录仅含首页和六个内嵌音频的 HTML，不含模型名、机器回读、原始路径、评分答案或制作凭据。仅供获准的本机内部听评。保留私有源目录的原始布局与音频，汇总时逐批核对冻结摘要、评审代号及完整性。混排误认同步标记该克隆模型下原声和被误认声音，不影响其他模型的结果。工作单不能证明评审人员身份或代替最终制作审核。

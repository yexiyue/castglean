# 32 个角色的首轮匿名选声

2026-12-19，macOS Apple Silicon。32 个位置的候选和同稿对照已经备齐。两位听评者尚未提交独立意见。此轮只选择偏好，待审录音不进官方目录。

## 听评者如何使用

1. 完整解压同一份离线包，保持 `index.html` 与 `audio/` 相邻。用浏览器打开首页，输入个人代号。两个人各用一个代号，评完再交流。
2. 先听同一短句，按角色目标比较候选。切到情绪、数字和长句，检查停顿、发音和音色是否稳定，也可以听原声、换另一组同稿对照。没有合适的可以全不选，拿不准可以稍后复听。
3. 记下具体疑点和时间。离开前导出个人 JSON，换浏览器、移动目录或本地存储不可用时，用该文件恢复。两人都处理完 32 个位置后，各自交回最后一份。不向听评者发送制作目录、模型映射或机器标记。

## 制作端记录

批次摘要、首批 ZIP 校验值、随机顺序和默认对照组保存在私有制作单中，另开批次会有新摘要。

| 分组 | 位置 | 原声候选 | 含两种克隆的总录音 | 机器标记重点复听 |
|---|---:|---:|---:|---:|
| 旁白 | 4 | 24 | 216 | 3 |
| 青年男声 | 6 | 38 | 342 | 25 |
| 青年女声 | 6 | 36 | 324 | 4 |
| 成熟男声 | 5 | 30 | 270 | 20 |
| 成熟女声 | 5 | 30 | 270 | 6 |
| 特色角色 | 6 | 36 | 324 | 13 |
| 合计 | 32 | 194 | 1,746 | 71 |

- 沿用[四声试样](pilot-screening.md)的 26 条原声，按[补充名单](../../../tools/voice-benchmark/roster.json)再做 28 个位置的 168 条。Qwen 1.7B VoiceDesign 和 VoxCPM 各提供 97 条。每个位置 6 条，时栩含两个补样共 8 条。参考摘要不重复，身份能否听辨仍待人工核验。
- Qwen 1.7B Base 和 VoxCPM 2B Q8 对每条参考各合成短句、情绪、数字人名、长句，共各 776 条。四声实验里的宿主录音和预置音色测试不进入这一轮。合计时长 8,362.3 秒。
- 最终入批技术拒收为零。制作过程中，F5-c、M2-c、S2-b 的两条设计路径分别统一改用 149389、179389、277243。情绪稿的一次满帧失败在两条克隆路径共同补录。另有三条 VoxCPM 短句独立补录，Y5-c 从 0.94 秒变为 1.55 秒，F2-a、M5-b 触发满帧拒收。由[固定种子表](../../../tools/voice-benchmark/paired.py)记录例外，保留另一引擎已通过的同稿录音。
- SenseVoice 本机回读经归一化后，951 条匹配，724 条只见已知同音差异。其余 71 条含原声 26、情绪 39、长句 3、短句 2、数字 1。机器标记只安排复听顺序，不能据此计算质量合格率或替任一模型背书。
- 对实际 ZIP 解压目录，在 Chromium 和 WebKit 断网验证播放、快速暂停和切换、分组、进度恢复、导出与错误批次拒绝。两端各解码完 1,746 条，逐条时长偏差不超过 5 毫秒。制作端另验 32 个位置、71 个疑点筛选、同稿切换和返回。浏览器演练数据不参与听评。

## 复跑与断点处理

从仓库根目录执行，Python 3.10 以上。沿用[小样复跑环境](pilot-screening.md#复跑与交接)和已核验的引擎、识别器与缓存。先分别设置以下路径。

- `bench_dir` 是构建目录，含 `bench` 和 `asr-build` 下的识别器。
- `out` 是已核验的四声私有归档，含主批、D1 补样、两路克隆和回读，以及 v3 宿主导入、重播及字节校验记录（`host-process-a`、`host-process-b`、`host-process-c`）。合并时会核对首组的宿主证据，早期缺记录的实验目录不能充当这份输入。
- `work` 供新增的 28 个位置使用，`delivery` 是独立交付目录。

程序、源录音、私有制作单、成绩和交付文件均在仓库外。不要把首次构建命令用于已有目录。

```bash
set -eu
tool=tools/voice-benchmark
reader="$bench_dir/asr-build/debug/examples/sensevoice_aux_readback"
mkdir -m 700 "$work" "$delivery"
python3 -B "$tool/batch.py" "$work" --bench-dir "$bench_dir"
for group in narrator young-m young-f mature-m mature-f special; do
  folder="$work/$group"
  python3 -B "$tool/readback.py" "$folder" "$folder/readback.json" --reader "$reader"
  python3 -B "$tool/readback.py" "$folder" "$folder/readback-voxcpm.json" --clone voxcpm --reader "$reader"
done
voice_round() { python3 -B "$tool/audition.py" "$out" "$work" "$@"; }
folder="$delivery/voice-audition-32"
archive="$delivery/CastGlean-voice-audition-32.zip"
voice_round build "$folder" --zip "$archive"
voice_round verify "$folder" --zip "$archive"
unzip -q "$archive" -d "$delivery/verify"
node "$tool/test_audition.mjs" "$delivery/verify/index.html"
node "$tool/test_audition_audio.mjs" "$delivery/verify/index.html"
```

[批处理](../../../tools/voice-benchmark/batch.py)可用 `--groups` 和 `--stages` 限定范围，复用已有结果时核对输入及录音。中断时先核实已完成的连续前缀、脚本、摘要与失败原因，使用[恢复工具](../../../tools/voice-benchmark/recover_probes.py)和已登记的种子，仅对完整批次内的技术拒收使用 `--rejected`。本轮两次满帧中断分别保留 60 和 112 条，另一次只替换一条过短录音并保留其余 119 条。保留原尝试，任何源文件改变后重新回读并建立独立批次，禁止覆盖已交付的映射。

## 两人独立评审时收回偏好

```bash
voice_round check "$first"
voice_round check "$second"
voice_round compare "$first" "$second" "$work/preferences.json"
voice_round review
node "$tool/test_readback_review.mjs" "$work/post-listening.html"
```

`check` 接受未完成的个人草稿。`compare` 要求两份同批次、不同代号、无空项或待复听项的记录。即使两人一致，结果仍为 `listeningAcceptance=pending`。首次执行 `review` 在私有目录生成复核页，已有页面直接复用。制作人依据疑点复听、核对文稿与撞声，再按[制作单](production.md#制作单)补齐独立评分、授权证据、兼容矩阵及正式样包验收。禁止将匿名偏好转填为正式评分。

## 2026-12-20 首期定稿

发行人明确以本批的完整个人选择定稿。复算全部 1,746 段录音、匿名映射、同稿转写与回读。原始选择、身份映射、试验音频和授权凭据保存在制作端。本期共选 22 声，另 10 个位置留空。制作者定稿只确定本期选用范围，双人独立质量测评没有执行。

[冻结与签发](production.md#入选发行)使用独立的选择和授权摘要。程序拒绝未答项、待复听项、重排、同一录音重复入选、与冻结批次不符的转写及制作证据。试听样本来自对应参考的 Qwen Base 真实克隆，不公开个人盲听材料。

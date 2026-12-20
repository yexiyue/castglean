# 中文四模型对照与四声试样

## 连续五句与回读

2026-12-19，macOS 26.6.2，M4 Pro，24 GiB，debug，TaleChime `0812961`。四个新进程依次从共享缓存加载，每个预置连续读同一组开场、短对白、时间车次及人名、长旁白、情绪转折。输入种子均为 3279，后端对种子的支持可能不同。加载和推理分开计时。RTF 为五次推理总耗时除以音频总时长。最大 RSS 和进程峰值取自 macOS `/usr/bin/time -l` 的两个独立字段。在同机另有编译等负载，未清空系统缓存。仅限本次预置与设备，不能按速度推断听感。

| 预置 | 设备 | 加载 s | 推理 s | 音频 s | RTF | RSS GiB | 峰值 footprint GiB | 推理失败 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen 1.7B CustomVoice · uncle_fu | Metal | 7.72 | 22.50 | 31.92 | 0.705 | 7.24 | 9.27 | 0/5 |
| VoxCPM 2B Q8 · narrator | Metal | 20.47 | 21.56 | 26.40 | 0.817 | 3.08 | 5.00 | 0/5 |
| Kokoro 1.1-zh-g2pw · zm_009 | Metal | 3.10 | 10.68 | 24.82 | 0.430 | 1.88 | 3.09 | 0/5 |
| MOSS nano-candle · Weiguo | CPU | 2.44 | 231.48 | 32.48 | 7.127 | 0.77 | 0.74 | 0/5 |

修订为 `backend-owned-text-v2:<模型修订>:official-backend-text-v3`。表内顺序的模型修订分别为 `0c0e3051f131929182e2c023b9537f8b1c68adfe`、`169f64d8b98bbaab1761e4ca3a83e6af653456cc-candle-v1`、`01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0` 和 `44502f80dbf9743528fa921cc544d662c685ebec`。包含各句计时、声道、采样率、峰值和原始文件摘要的私有 `results.json` SHA-256 为 `e12ee82ae4a50a92b0953a3e2a2c79d42a2d49c42166a97a3bb3552ee3e2a74d`。20 条均通过 PCM 检查，保留 MOSS 双声道。

### 供听评后查阅的线索

SenseVoiceSmall INT8 本机回读 9.98 秒，11 条归一后匹配、7 条仅列出的同音字差异、2 条重点复听。四份数字句的时间和车次均正确。AI 辅助初听全部 20 条并慢放疑点，未给分。

- Qwen 在「她低声问」附近被回读为「他低一声问」。0.78 倍速下未确认独立的「一」音节。长旁白换气较明显。
- VoxCPM 的「我们走吧」末尾有稿外发声。该短句与另外四句听上去声线差异明显。复核重点是跨句身份，勿用无固定参考的 narrator 代替一个稳定的角色身份。
- Kokoro 语速较均匀，注意情绪句的停顿。MOSS 情绪句末「你」听感短促，即便回读一致也应核对尾音。

### 内存复测

同机重跑 Qwen CustomVoice 五句，峰值从 9,954,319,728 到 9,954,958,776 字节，五份 WAV 与上表逐一相同。Qwen 1.7B Base 使用 Q 组第 3 轮四声连续合成十六句，RSS 为 6,850,215,936 字节，峰值为 12,742,958,472 字节（11.87 GiB）。十六份 WAV 与[同稿对照](pilot-screening.md)逐一相同。统一内存设备上按进程峰值向上取整，作为这两条 Metal 路径即时自动合成的[余量预算](routing-validation.md)。长书、更大批次、其他硬件和独立 GPU 内存仍需另测。

### 复跑五句

在仓库根目录运行，前提为所有对应资源已在本机缓存。每次使用新目录，保留原始日志、音频和私有 `preset-blind.json`。两人分别打开同一批次的匿名页，完成后才查看复核页。提交时按盲听页批次、原始音频和评分完整性复核。该页每次随机分两组，每声提供五个片段和一次未知声辨识，不覆盖全部六种两两组合。

```bash
umask 077
tool="$PWD/tools/voice-benchmark"
out=$(mktemp -d)
bash "$tool/build.sh" "$out"
bash "$tool/readback-build.sh" "$out"
python3 -B "$tool/baseline.py" "$out/bench" "$out/models"
python3 -B "$tool/blind.py" page "$out/models" "$out/model-listening" --presets
python3 -B "$tool/readback.py" "$out/models" "$out/models/readback.json" --presets \
  --reader "$out/asr-build/debug/examples/sensevoice_aux_readback"
python3 -B "$tool/inspection.py" "$out/models" "$out/models/readback.json" "$out/model-readback"
# 收齐两名独立评审的完整导出后
python3 -B "$tool/blind.py" compare "$out/models" first.json second.json --presets
```

## 早期首句对照的范围

本页保留早期预置对照。后续已补齐 VoiceDesign、制作原创试样并跑通六个两章工程。[原创四声筛选与新进程验收](pilot-screening.md)取代下文关于资源缺失、未做工程复验和 5.4 状态的判断。四模型人工听评分仍然缺失。

2026-12-19，macOS 26.6.2，M4 Pro，24 GiB。只用本地 Hub 快照与 CastGlean debug 目录已有的 TaleChime 库（9a042e036f8aedb5）。机器同时编译，试样与基线存在并行负载。仅用于检查可运行性，不能据此更改推荐顺序。

## 复跑早期首句与预置演练

在仓库根目录执行。需要已有同一工具链的 macOS debug 构建依赖。下列基线命令只加载现有资源。每轮用新目录，保留输入、日志与音频，勿提交。

```bash
out=$(mktemp -d /tmp/cg-voice.XXXXXX)
tool="$PWD/tools/voice-benchmark"
bash "$tool/build.sh" "$out"
bash "$tool/run.sh" "$out"
mkdir "$out/voices"
ln "$out/bench" "$out/voices/bench"
bash "$tool/candidates.sh" "$out/voices"
bash "$tool/clones.sh" "$out"
python3 -B "$tool/chapters.py" "$out/clones" "$out/chapters"
python3 "$tool/review.py" "$out" "$out/listening"
for dir in "$out" "$out/voices" "$out/clones" "$out/chapters"; do
  (cd "$dir" && python3 "$tool/check.py" > checks.tsv)
done
```

四个进程各合成一次自写句「雨停了，林舟推开窗。」。加载为新进程 Engine::load 墙钟时间，含资源检查，未清文件缓存。合成为首句完整 PCM 耗时，不含落盘。RTF 为合成秒数除以音频秒数。峰值为 macOS time -l 的进程最大 RSS，未单独测 GPU。日志每行依次为编号、合成秒、音频秒、RTF、浮点绝对峰值。

## 试样与筛选

本轮基线采集时 VoiceDesign 尚未就绪。使用 Qwen 1.7B CustomVoice 快照 0c0e3051f131929182e2c023b9537f8b1c68adfe 做内部预置声线演练。每声分别用沉稳、清晰、自然三种提示，默认采样，接口未设种子。保留实际 WAV 和摘要，复跑可能不同。下表为输入稿，待逐字核听。

| 位置 | 预置 | 输入稿 |
|---|---|---|
| N1 男旁白 | uncle_fu | 山路尽头，亮起了一盏灯。 |
| N2 女旁白 | serena | 薄雾散去，河面渐渐亮了。 |
| D1 男对白 | ryan | 等等，你听见钟声了吗？ |
| D2 女对白 | vivian | 别急，我陪你一起去找。 |

同一预置的三次演绎仅作试样。未核实克隆、试听和再分发许可，全部搁置，不进入官方包。

## 盲听记录模板

每设备每样本由两人独立听评，隐藏模型、风格和文件名，随机编号。各项 1–5 分，单项均值均须至少 4，错漏、串读、漂移或同组混淆须返工。未听评留空。

| 设备 | 编号 | 评审 | 自然度 | 身份稳定 | 角色适配 | 错漏与时间点 | 同组辨识 | 结论 |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |

未测 Windows、独占设备重复轮次、真实章节、人工盲听与克隆复核。

## 当次实测

| 模型与预置 | 设备 | 加载 s | 合成 s | 音频 s | RTF | RSS GB | 失败/尝试 |
|---|---|---:|---:|---:|---:|---:|---:|
| Qwen 1.7B CustomVoice uncle_fu | Metal | 24.26 | 6.55 | 2.64 | 2.48 | 3.24 | 0/1 |
| Kokoro 1.1-zh-g2pw zf_001 | Metal | 3.68 | 1.29 | 2.29 | 0.56 | 1.96 | 0/1 |
| MOSS nano-candle Weiguo | CPU | 2.59 | 17.94 | 2.96 | 6.06 | 0.77 | 0/1 |
| VoxCPM 2b-q8_0 narrator | Metal | 27.79 | 7.30 | 2.43 | 3.01 | 2.84 | 0/1 |
| VoxCPM 同句额外并行进程 | Metal | 23.19 | 2.83 | 2.13 | 1.33 | 3.08 | 0/1 |

两次 VoxCPM 同时运行，耗时波动明显。MOSS 为 48 kHz 双声道，VoxCPM 为 48 kHz 单声道，其余为 24 kHz 单声道。工具调试首轮因数据与缓存目录嵌套，四项均在注册前失败，拆为同级目录后重跑，表内只计实际推理。

四声试样共 12/12 成功，单进程用时 43.38 秒，含加载 13.19 秒。全部 24 kHz 单声道 PCM16，摘要互异，未发现满幅采样。按沉稳、清晰、自然顺序记录秒数。

| 位置 | 沉稳 | 清晰 | 自然 |
|---|---:|---:|---:|
| N1 | 3.12 | 2.96 | 2.80 |
| N2 | 2.96 | 2.80 | 2.40 |
| D1 | 2.56 | 3.44 | 2.24 |
| D2 | 2.16 | 2.16 | 2.00 |

D1 清晰版比自然版长 1.20 秒，优先复听停顿与重复。时长差异本身不能判定错读。

## 克隆对照与离线听评

Qwen 1.7B Base 在 Metal 上使用四声的自然版与原输入稿逐声克隆。每声合成短句、数字人名、长句和模拟跨段对白各一条。16/16 成功，共约 73.13 秒，满幅采样为零。进程耗时 80.79 秒，峰值 RSS 5.28 GB。模拟跨段为一次请求，不覆盖桌面分段或续跑。自然版仅用于固定对照，尚未按听感筛选。D1 使用英语预置，需特别检查普通话发音。

打开输出目录的 listening/index.html，可离线听四模型同句、四组参考与克隆、每组三个备选，导出独立评分。两位评审使用同一份页面，分别保存结果，收齐后才用 key.json 还原编号。页面内嵌音频，仅限本地复核。禁止提交页面、原始 WAV 或映射。没有人工结论前不生成正式评分或安装包。

两份评分另存为 first.json 和 second.json。运行 `python3 tools/voice-benchmark/compare.py "$out/listening/manifest.json" first.json second.json`，核对评审代号、完整性、分值、顺序及逐条样音摘要。输出含单项均值、低分项、备选分歧和原始备注。汇总没有发布权限，须另行逐项核实听检清单与来源证明。

## 2026-12-19 四声跨进程试跑

在同一台 M4 Pro 上使用上述四份自然版内部试样和 Qwen 1.7B Base Metal。新建独立工作目录，使用本地模型缓存并设置 `HF_HUB_OFFLINE=1`，两章分别启动进程、重新装入同一组参考，第二章交换对话先后顺序。每句独立合成，脚本、角色顺序见[试跑工具](../../../tools/voice-benchmark/chapters.py)。不传工程或用户正文。

| 章节 | 声音顺序 | 引擎加载秒 | 进程总秒 | 原始音频秒 |
|---|---|---:|---:|---:|
| 渡口 | N1、D1、D2、N2 | 8.65 | 18.51 | 8.19 |
| 靠岸 | N1、D2、D1、N2 | 6.85 | 15.66 | 8.99 |

8/8 段为 24 kHz 单声道 PCM16，均非静音，满幅采样数为零。运行前后四份参考、逐字稿文件及第一章录音摘要保持一致。供听审的拼接版另加三段 300 ms 静音，未改变原始分句文件。工具测试覆盖重复参考与第二次运行篡改既有录音时拒绝通过。

本次只验证引擎进程重建和分句生成，未物理断网，未执行桌面应用的官方包安装、自动推荐、采用与重启恢复。摘要检查不能证明听感、音色一致或没有串读。后续宿主测试和仍待补齐的证据见[筛选报告](pilot-screening.md)。

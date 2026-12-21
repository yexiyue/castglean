# 本地录音分析

桌面运行时使用 [Rust 分析库](../../crates/voice-analysis/src/lib.rs)、WORLD、RustFFT、ONNX Runtime CPU 和 TaleChime 的 Candle ECAPA 编码器。无需安装 Python、PyTorch 或额外服务。旧版实验用的 `~/.castglean/voice-traits-v1` 不会被读取或自动清理。

## 使用

1. 在音色库点「选择」，勾选录音，点「分析音色」。无需下载即可测量音高、语调起伏和高频。22 个官方参考已有内置结果。
2. 如需分类，打开「模型中心 → 分析模型」，按需准备 Speaker Age 或 Speaker Gender。也可以从音色库选中录音后的获取链接进入。两者独立下载，准备前会显示下载量。
3. 比较年轻感与成熟感时，分别准备 ECAPA-TDNN 和 AISHELL-3。两者合计约 17.77 MB，无需下载完整语音合成模型、原始录音或 ONNX 分类器。
4. 准备后返回音色库，重新选择录音分析即可补齐缺少的分类。已完成但低置信度的字段留空，不反复运行。结果可在音色库搜索，不覆盖人工描述。

| 可选模型 | 资源 | 用途 |
| --- | ---: | --- |
| [ECAPA-TDNN](../../src-tauri/src/engine/voice_models/ecapa.rs) | 17,717,712 B | 24 kHz 单声道，1024 维，Rust CPU |
| [AISHELL-3](https://huggingface.co/yexiyue/talechime-resources/tree/1933134b213b9cd46099cbb0c1ade969f88be17d/native/castglean-voice-traits-v1) | 50,964 B | 四个真人分组中心，与编码器摘要绑定 |
| [Speaker Gender](https://huggingface.co/empiriolabsai/speaker-gender/tree/ba8aead476ae327c9edd2b3f7e880dfed85fef99/onnx) | 356,452,444 B | 男声、女声，最高分 ≥ 0.70 |
| [Speaker Age](https://huggingface.co/empiriolabsai/speaker-age/tree/ce82c3d204c68fb8e1379c382eee90e74b963d65/onnx) | 817,981,705 B | 听感年龄段，最高分 ≥ 0.50 |

[资源清单](../../src-tauri/src/engine/voice_models.rs)固定仓库修订、文件名、字节数与 SHA-256。模型中心使用共享 Hub 缓存和已有下载源设置。分析时仅读本机文件，不上传录音。每次选择最多分成每批 128 条，模型在一批内复用。单条 WAV 上限 16 MiB，取前 15 秒，需单声道或双声道、16–96 kHz、至少两秒且有足够清晰人声。

## 开发验证

从仓库根目录运行。前两个变量分别指向模型中心使用的 Hub 缓存和以音色 ID 命名的官方参考 WAV 目录。

```sh
export CASTGLEAN_TEST_HUB=/path/to/hub
export CASTGLEAN_TEST_REFERENCES=/path/to/audio
(cd src-tauri && cargo test --locked -p castglean-voice-analysis)
(cd src-tauri && cargo test --locked --lib native_matches_published_analysis -- --ignored)
(cd src-tauri && cargo test --locked --lib native_incremental_library_analysis -- --ignored)
cargo run --locked --manifest-path crates/voice-analysis/Cargo.toml --example measure -- \
  /path/to/gender.onnx /path/to/age.onnx "$CASTGLEAN_TEST_REFERENCES"/*.wav
```

测量工具打印 ID、Hz、半音跨度、高低频比、性别索引和分数、年龄段索引和分数。使用可信的固定权重，宿主测试另会校验模型与参考音频摘要。清单或算法变更后应复核静态表、缓存版本和[跨录音实验](../../docs/research/voice-trait-analysis-models.md#八跨录音复测与集成决定)。

另有仅供研究的 `compare_pitch.py`，用独立环境中的 numpy、soundfile、scipy、praat-parselmouth 0.4.7、pyworld 0.3.5 和 setuptools 80.10.2 复核 Praat 与 WORLD 差异，参数为参考和试听目录。应用构建与运行均不调用它。

### 单独验证 ECAPA 与样例库

在 `src-tauri` 目录运行下列命令。测试根目录使用新的绝对路径。参考目录是包含 young-m-01、young-f-03、mature-m-02 和 mature-f-01 四条原始 WAV 的目录。

```sh
export CASTGLEAN_TEST_MODEL_ROOT="$(mktemp -d)"
export CASTGLEAN_TEST_ENDPOINT=https://huggingface.co
export CASTGLEAN_TEST_ECAPA_ONLY=1
export CASTGLEAN_TEST_HUB="$CASTGLEAN_TEST_MODEL_ROOT/hub"
cargo test --locked --lib prepare_and_verify_voice_models -- --ignored
cargo test --locked --lib ecapa -- --ignored
```

第一步经过宿主的准备计划、下载、校验、再次盘点，第二步离线比对原始完整权重的分差，并验证导入、补算和重复使用。详见[实验与限制](../../docs/research/voice-trait-analysis-models.md#真人样例中心与-ecapa)。

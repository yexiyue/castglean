# 章内 CPU 模型缓存验收

## 2026-11-30 性能对照

在 Apple M4 Pro、24 GiB 统一内存上的 macOS Rust 调试宿主执行。每组用四段公开合成文本，按 A、B、A、B 合成。A 为 Kokoro `1.1-zh-g2pw` 的 `zf_001`；B 分别为 MOSS `nano-candle` 的 `Weiguo` 与 VoxCPM `2b-q8_0` 的 `narrator`。每轮独立进程和临时任务库，串行运行；模型权重来自同一已就绪 Hub 文件缓存。测试固定采样种子 42，应用的正常采样不受影响。

单实例组将测试内存探针读数设为零，实际走生产回退分支；自动组使用本机内存读数和 macOS 压力信号。首段可播计至首个有声单元完成落盘并更新宿主状态，整章计至成品物化且引擎关闭，峰值 RSS 为 `/usr/bin/time -l` 的全进程数据。计时不含构建、测试夹具准备和最终文件摘要校验。两种模式都验证逐段执行和媒体可读性。

| 组合 | 模式 | 实际加载 | 首段可播 | 整章耗时 | 峰值 RSS |
| --- | --- | ---: | ---: | ---: | ---: |
| Kokoro＋MOSS | 强制单实例 | 4 | 5.85 秒 | 48.94 秒 | 1.91 GiB |
| Kokoro＋MOSS | 自动缓存 | 2 | 5.92 秒 | 42.75 秒 | 2.39 GiB |
| Kokoro＋VoxCPM | 强制单实例 | 4 | 5.81 秒 | 131.46 秒 | 5.18 GiB |
| Kokoro＋VoxCPM | 自动模式回退单实例 | 4 | 6.60 秒 | 131.52 秒 | 4.80 GiB |

本次每组每模式运行一次。同组两轮的整章 WAV SHA-256 均一致。MOSS 组的音频为 9.51 秒，VoxCPM 组的音频为 7.30 秒。MOSS 组两实例常驻节省 6.19 秒（约 12.6%），峰值 RSS 增加约 0.48 GiB。VoxCPM 自动组执行期间采到 macOS 内存压力警告，任务触发回退，未观察到加载次数或整章耗时收益。VoxCPM 两轮的 RSS 差值属于两次单实例样本之间的差异。参见 [Apple XNU 内存压力说明](https://github.com/apple-oss-distributions/xnu/blob/main/doc/vm/memorystatus_notify.md#memory-pressure)。

## 复现

在 `src-tauri/` 构建测试，只运行基准对应的忽略用例。每个组合各起一个进程。

```sh
cargo test --locked --offline --lib --no-run --message-format=json > /tmp/castglean-bench-build.jsonl
bench_bin=$(jq -r 'select(.target.name=="castglean_lib" and .executable!=null) | .executable' /tmp/castglean-bench-build.jsonl | tail -1)
CASTGLEAN_HUB_CACHE="$HOME/.cache/huggingface/hub" \
CASTGLEAN_CPU_CACHE_PAIR=moss CASTGLEAN_CPU_CACHE_MODE=single \
/usr/bin/time -l "$bench_bin" \
  --exact chapter_audio::execution::tests::benchmark_chapter_cpu_model_cache --ignored --nocapture
```

`CASTGLEAN_CPU_CACHE_PAIR` 接受 `moss`、`voxcpm`，`CASTGLEAN_CPU_CACHE_MODE` 接受 `single`、`cached`。实时内存压力会影响自动模式是否使用备用槽位。MOSS 组合也支持 `lifecycle`，用受控的内存探针验证生命周期。此对照覆盖本机 CPU 宿主，Metal、CUDA 和其他平台另行验证。

## 自动化检查

Rust 格式、全目标 Clippy（警告视为错误）、rustdoc（警告视为错误）和本变更的 OpenSpec 严格校验通过。常规宿主测试 481 项通过，14 项显式忽略。上面四组真实权重基准分别显式执行，验证顺序、媒体发布、缓存负载和资源清理。常规宿主测试覆盖取消、中断后续跑和沿用已完成产物。

## 提交前复验

- 内存准入和保留判断均读取当次采样，避免探针失败后沿用历史读数。请求第三种配置时在淘汰备用模型前先判断是否应退出缓存。取消后跳过留有旧实例时的加载重试。
- 真实 Kokoro＋MOSS 用例覆盖两个模型同时驻留后取消，验证两个实例均能关闭。新执行只处理剩余两段，并保留先前两段的媒体身份。随后模拟先低后高的内存探针，核对第三种配置到来时先触发回退，读数恢复后依然只留单实例。

- macOS 的内存探针接受包含所需字段的结构前缀。最终自动模式复测加载 2 次，首段 5.93 秒，整章 42.96 秒，峰值 RSS 2.01 GiB，WAV SHA-256 与上面的 MOSS 对照一致。

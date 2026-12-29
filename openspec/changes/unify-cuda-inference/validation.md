# CUDA 验证边界

## v0.3.7 音频管道与 CUDA 试听

2026-12-30，[TaleChime c29745a](https://github.com/yexiyue/talechime/actions/runs/52562954648) 发布 Windows 和 Linux 各两份 GPU 组件。桌面端同步使用协议 v4。macOS 上用本地 Kokoro CPU 权重和同一独立进程，分别验证试听及章节请求。两次均返回 24 kHz、66,720 个采样，峰值约 0.371，结果不经过临时 WAV。

v0.3.6 的 [Linux 打包任务](https://github.com/yexiyue/taletwill/actions/runs/52565270007)在跨线程命令上出现 E0477，该标签未公开安装包。加入 macOS 也能复现的 Send 约束回归后修正异步回调，保留原标签，以 v0.3.7 构建。

桌面 Rust 单测通过 921 项，忽略 39 项。覆盖 cuDNN 数字版本、CUDA 13 子目录、回退探测、分块接收期间取消和设备列表。前端单测通过 434 项，设置、试听表单与模型推荐等 18 项浏览器回归通过。模拟宿主下验证 OmniVoice 默认 CUDA 和手选 CPU 提交的请求，修正风格指令超长时输入框未接收焦点的问题。

本次按要求直接发布稳定版。尚需在 Windows 11 / RTX 5070 上重新检测 cuDNN，启用后分别验证全新 MOSS 章节、OmniVoice 试听和 IndexTTS 克隆。历史日志无法区分采样异常和临时文件操作失败，也未记录旧版试听的实际设备。未完成 Linux GPU 推理和三平台原地升级实测。

### v0.3.7 正式包复验

2026-12-30 02:57（北京时间），[桌面发行](https://github.com/yexiyue/taletwill/actions/runs/52569442927)从 `b75a0ce3` 发布 [v0.3.7](https://github.com/yexiyue/taletwill/releases/tag/v0.3.7)。macOS ARM 运行器四次排队超时后重试通过，复用了 Windows 和 Linux 产物。GitHub Latest、全部 13 项资产及校验表、两仓提交、GPU 构建号和三平台更新签名已核对。CrabNebula stable 的 updater.json 与 GitHub 一致，使用 0.3.5 请求三平台更新均返回 0.3.7。[官网](https://github.com/yexiyue/taletwill/actions/runs/52591125638)已部署并逐项核对下载地址。

[Windows 和 Linux 安装检查](https://github.com/yexiyue/taletwill/actions/runs/52591038981)使用已公开安装包，Windows 复核 NSIS 和安装后的四个引擎摘要，WebView2 展示目录 1.0.1 的全部 22 个音色。Linux 检查 AppImage 依赖、四个引擎及无 GPU 环境启动。Mac 本地校验 DMG，挂载后核对临时签名、arm64 架构及版本，未启动应用。上述检查不涉及 NVIDIA 实机合成。

## 首发组件与 v0.3.5

2026-12-29，[TaleChime c43a48e](https://github.com/yexiyue/talechime/releases/tag/gpu-c43a48ea3f9ccf49b29c035f1c0f6623838229cf) 在 [独立流水线](https://github.com/yexiyue/talechime/actions/runs/52505288977) 生成四份正式组件。下载后核对每份 GitHub 构建证明、工作流、main 分支、提交及摘要，验证协议 v3、八个程序的身份与资源路径、平台许可证归档。SDK 与 GPU 程序分开锁定。旧版试构建不进入发行路径。

macOS 上用相同的 serve 入口和本地 Kokoro 缓存运行临时 CPU 测试程序。过期模型修订和未知音色均被拒绝，合法音色返回 24 kHz、34,320 个有限值采样，峰值约 0.30。签名候选实机首启与单章制作仅获本版豁免，未验证 GPU 硬件、升级和真机听感。

### v0.3.5 正式包复验

2026-12-29，[桌面发行任务](https://github.com/yexiyue/taletwill/actions/runs/52514653571)从 `f6576879` 发布 [v0.3.5](https://github.com/yexiyue/taletwill/releases/tag/v0.3.5)。核对构建清单中的两仓提交、引擎构建号和发行摘要。CrabNebula stable 更新清单与 GitHub 副本逐字节一致，含三平台更新签名。官网下载页三个按钮分别匹配 stable 的对应安装包。

Windows 取包验签用时 14 秒，Linux 用时 9 秒。Windows 构建安装包并签署更新耗时 43 分 13 秒，v0.3.4 同一步骤耗时 78 分 39 秒。Windows 整个任务耗时 47 分 24 秒，其中 Rust 编译耗时 38 分 09 秒。macOS 首轮因运行器排队取消，重试后从推送标签到公开共约 79 分钟。

[安装复验](https://github.com/yexiyue/taletwill/actions/runs/52528378271)从已发布的资产取包。首次复验在下载前因目录参数错误退出，开发分支改用 `--dir` 后重跑，未重建安装包。

| 平台 | SHA-256 | 覆盖范围 |
| --- | --- | --- |
| Windows x64 | `a227c00125b31e94514a92759e485840107a2dcf1d12c11795434869459b304b` | NSIS 安装、四个引擎摘要、WebView2 展示目录 1.0.1 的全部 22 个音色 |
| Linux x64 | `f9c29291daa5a63afd3528fef9ecd5965fcfea93b7f0c3bfc2a85d36ce4066ac` | AppImage 解包、四个引擎摘要和动态依赖、无 GPU 环境打开窗口 |
| macOS arm64 | `39d3c0e838fc62073614a4f0fdc361fbc2319b1eea82e0cce947a1264585ba88` | 本地只读挂载 DMG，检查镜像完整性、临时签名、版本和架构，未启动应用 |

## 历史试构建协议 v2

2026-12-29，TaleChime [42bded0](https://github.com/yexiyue/talechime/commit/42bded025864b14dbc1196218fb7c54fa1e6d02d)。macOS 本地编译独立入口，验证无 CUDA 设备时返回不可用、正常关闭和旧版本拒绝。协议测试覆盖参考摘要不符、采样参数和回读策略传递。Windows、Linux [原生试构建](https://github.com/yexiyue/talechime/actions/runs/52499597297)与组件发行分开记录，构建成功不能代表 GPU 推理通过。

- 使用同一 `isolated::serve` 入口的临时 CPU 测试程序和本地缓存的 Kokoro 1.1-zh-g2pw，在空白临时目录里完成探测、加载、合成和关闭。验证 `zf_001` 返回 24 kHz 浮点单声道 WAV，包含 34,080 个有限值采样，峰值约 0.30。测试程序未投入发行。
- 桌面端核对 Windows MSVC、Linux GNU 的锁定依赖树，宿主不含 `cudarc`、`candle-kernels` 和 `cudaforge`。管道测试覆盖协议与架构清单匹配、真实模型目录的能力回传、24 kHz PCM、取消回收和错误分类。打包脚本测试拒绝错误来源、篡改文件、缺失架构和混合构建。
- 独立试构建完成，耗时见[交付记录](../../../docs/knowledge/decisions/parallel-gpu-builds.md)。核对试构建工作流、来源分支、提交及 GitHub 归档摘要后，下载四份 ZIP，使用桌面端的 `unpack`、`collect` 和 `attach_workers` 验证两个架构的八个二进制文件、协议、运行号、摘要和路径。Windows 四个 PE 程序映射到 `engine/`，Linux 四个可执行 ELF 映射到 `/usr/libexec/taletwill/`。没有把临时归档加入正式下载逻辑。
- 未发布 GPU 组件或桌面版本。GitHub 正式构建证明、已安装应用及显卡实测待验。

## 旧桌面进程本地回归

2026-12-29，macOS Apple Silicon，TaleChime ad4e44d，未发布。

- TaleChime 在 isolated、kokoro 组合下验证协议、目录、状态、音频暂存和多采样率。桌面 Rust 单测覆盖选卡、故障分类、子进程退出、克隆引用、加载取消时进程回收、连续收听识别冻结设备以及章节恢复。
- Windows MSVC 和 Linux GNU x86_64 交叉检查锁定依赖树。默认宿主不引入 cudarc，cuda-worker 启用七组模型 CUDA，不链接 cuDNN。cudnn-worker 仅启用 IndexTTS 2.5 的 CUDA 加速。
- 发布脚本单测模拟 CUDA 13 对应的 cuDNN 归档选择、双架构四份进程构建、Windows 导入隔离、旧 PTX 拒绝和 AppImage 资源路径。浏览器测试模拟桌面 IPC，核对向导和设置里的缺库、驱动过旧、检测失败、官网链接、复查和偏好。覆盖中文亮色、英文暗色小窗口。
- TaleChime 独立推理组合通过 14 项，IndexTTS 后端组合通过 67 项、忽略 1 项，桌面 Rust 单测通过 913 项、忽略 39 项（含需要真实进程的用例）。前端单测通过 434 项，向导与设置浏览器测试通过 11 项，发布脚本测试通过 34 项，因本机缺少 minisign 跳过 1 项。格式、Clippy、rustdoc、绑定导出、类型检查、前端构建及依赖边界检查通过。
- 测试具体模型时取桌面资源目录与进程目录交集。VoxCPM2 使用 Q8_0，实验性 2b-bf16 仅在 CUDA 构建注册，不计入桌面可用型号。实际原生包、驱动加载、显存峰值及合成速度仍需下列真机验收。

## Windows 和 Linux 待验

每个平台记录安装包版本、驱动与 Toolkit 版本、计算能力、显存、模型及修订、实际设备、首段耗时和整章实时率。不得记录原文、参考录音或凭据。

1. 在无 NVIDIA 依赖的干净环境中安装并启动，核对主程序不依赖 CUDA、包内含两个架构各两份推理程序，使用 CPU 完成一章。
2. 分别模拟不支持的 GPU、查询失败、旧驱动和缺少系统运行库。只给后两项提供对应官网操作。旧版私有目录不参与检测。默认路径安装并重新检测后启用，重启直接生成章节。
3. 覆盖计算能力 8.6、8.9 和 12.0，核对实际进程目标 86、86、120。多卡核对进程所在 GPU 与显存预算一致。小显存验证 CPU 路径。未安装 cuDNN 时验证 IndexTTS 使用 CPU 及其他模型使用 GPU。安装后验证 IndexTTS GPU 克隆，移除 cuDNN 后检查冻结恢复阻断。
4. 逐一核对进程返回的八组后端及具体模型。按能力覆盖预置、参考音色、风格、MOSS Nano 回读、原始采样率、混合章节、播放和导出。对同一段非私密样例对比 CPU 与 GPU，用实际数据判断性能。
5. 在加载和合成期间分别取消，检查子进程回收和暂存清理。关闭 CUDA 偏好后恢复原 CUDA 任务，核对设备不变。原设备不可用、参考变更或模型修订改变时应阻断，已采用的音频应可播放。

## 真实进程快速检查

准备系统运行库、对应平台的四份推理程序和已校验的预置模型。将 `TALETWILL_CUDA_TEST_DIR` 指向包含进程的目录，`TALETWILL_CUDA_TEST_CACHE` 指向 Hub 缓存。在 src-tauri 下执行以下命令。

```sh
cargo test --locked --lib installed_cuda_worker_synthesizes -- --ignored --nocapture
```

默认检查 Kokoro 的 1.1-zh-g2pw 和 zf_001。检查其他预置时分别设置 `TALETWILL_CUDA_TEST_BACKEND`、`TALETWILL_CUDA_TEST_MODEL`、`TALETWILL_CUDA_TEST_VOICE`。测试按系统设备选进程，核对目录、加载、有效非静音 PCM 和进程正常退出。克隆、取消和恢复另按真机步骤执行。

### IndexTTS 克隆

额外准备适用于 CUDA 13 的 cuDNN 9、IndexTTS 2.5 模型缓存和一段获得授权的 1 至 15 秒 WAV，通过 `INDEXTTS_REFERENCE_WAV` 指定文件。以下命令使用临时音色库，验证独立进程的模型目录、参考指纹、加载、22.05 kHz 非静音单声道输出和正常关闭。

```sh
cargo test --locked --lib installed_cudnn_worker_clones_indextts -- --ignored --nocapture
```

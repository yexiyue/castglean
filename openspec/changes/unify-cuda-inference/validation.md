# CUDA 验证边界

## 本地回归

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

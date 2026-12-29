# 系统 CUDA 与多模型章节加速

2026-12-29，适用 TaleTwill 开发版 Windows x64 和 Linux x86_64。取代[早期 Windows 私有运行库方案](../../../openspec/changes/release-desktop-app/design.md)。旧版下载与 RTX 5070 的验收记录仅适用于当时的版本。

## 为什么显卡支持 CUDA 仍提示下载

旧宿主检查应用私有的 DLL 清单，系统已有 CUDA 也无法满足该检查。旧推理进程还限定计算能力 12.0、单个 Kokoro 模型和固定采样率。TaleChime 可以加载其他后端，但桌面 CPU 进程和独立的 CUDA 进程有各自的编译特性和设备目录。只改界面或放宽设备判断无法补齐缺少的内核、模型与音色处理。

## 当前职责

- 用户安装 NVIDIA 驱动及 CUDA Toolkit 13.0.2。应用只检查系统运行库。Windows 检查 Program Files 下 CUDA v13.0 的 bin 和 bin/x64，Linux 检查 /usr/local 下的标准 CUDA lib64 及系统库目录。非标准安装目录未覆盖。私有安装文件留在原处。只有 TaleChime 构建独立引擎需要 CUDA 编译工具链。
- [显卡检测](../../../src-tauri/src/engine/cuda/driver.rs)使用 TaleChime SDK 导出的[架构表](https://github.com/yexiyue/talechime/blob/c43a48ea3f9ccf49b29c035f1c0f6623838229cf/crates/talechime/src/isolated/targets.json)。TaleChime 按目标编译 Candle 内核并核对嵌入的 PTX 标记。桌面端核验构建证明和归档内容。计算能力 8.6 和 8.9 使用 86，12.0 使用 120。多个兼容设备选择显存最大者，按 UUID 限制进程可见设备。
- TaleChime 独立程序负责协议 v3、模型目录、Engine 生命周期、参考安装、推理和临时浮点 WAV 校验。cuda-tts 组合七组已有后端。IndexTTS 2.5 复用引擎已有的 indextts-cuda-cudnn 特性。每个架构分别构建普通 CUDA 和 cuDNN 程序，独立动态链接，共用同一入口和协议。cuDNN 缺失或自检失败时，普通模型仍可使用 CUDA，新的 IndexTTS 任务保留 CPU 路径。
- [桌面宿主](../../../src-tauri/src/engine/cuda/host.rs)管理用户偏好、进程路径、关闭、取消和故障分类。只有模型出现在进程目录、已启用且符合显存预算时，新任务才优先使用 CUDA。章节路由取桌面资源目录和进程能力的交集。例如 VoxCPM2 可使用 Q8_0，实验版 2b-bf16 仅在 CUDA 构建注册，当前 CPU 宿主无法管理该变体。目录探测未加载全部权重，不能证明每个模型都能完成合成。
- [章节执行](../../../src-tauri/src/chapter_audio/execution.rs)通过[统一的执行接口](../../../src-tauri/src/engine/render.rs)共用预置音色、参考指纹、计划文本、风格和可用的回读策略。宿主选择冻结参考后只发送私有暂存区内的音色 ID 和资产摘要，避免在子进程重新解析工程。续跑与重录保留冻结设备类型和资源身份。失败不会改写已采用的录音。试听、设计等本地入口继续使用本地引擎的设备目录。

## IndexTTS 依赖

2026-12-29，普通 CUDA 卷积在 IndexTTS 有跨步布局限制。使用 TaleChime 的 cuDNN 路径保留既有推理实现。构建采用 Candle 02188fc、cudarc 0.19.10 和 [NVIDIA cuDNN 9.21.0 的 CUDA 13 组件清单](https://developer.download.nvidia.com/compute/cudnn/redist/redistrib_9.21.0.json)，仅供编译和链接，安装包不带运行库。用户可按 [Windows](https://docs.nvidia.com/cudnn/installation/backend/windows/) 或 [Linux](https://docs.nvidia.com/cudnn/installation/backend/linux/) 指南安装完整 cuDNN 9 运行库。应用检查 Windows 标准 NVIDIA/CUDNN/v9.x 下的 bin、CUDA 目录和 Linux 系统库目录。仅找到主库仍需通过引擎卷积自检。按进程目录选择模型，不把可选进程加载失败报告为驱动异常。

[本地回归与待验矩阵](../../../openspec/changes/unify-cuda-inference/validation.md)分开记录模拟、原生构建及显卡实测证据。

## 取消与恢复

2026-12-29，Windows 和 Linux 独立进程。丢弃等待启动或读取 WAV 的异步任务无法停止已开始的阻塞操作。取消仅打断管道通信，等启动和文件读取结束，进程退出后清理暂存目录及释放章节许可。引擎对协议异常和断管同样执行关闭，WAV 使用缓冲写入。探测与安装共用更新准入锁。

恢复和重录时，已有探测快照可能早于运行库或显卡变化。连续收听先按模型和引用识别可续跑任务，写入前重新核对冻结设备、实时目录和显存预算。验证范围见[回归与真机清单](../../../openspec/changes/unify-cuda-inference/validation.md)。

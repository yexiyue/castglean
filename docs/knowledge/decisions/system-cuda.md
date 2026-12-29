# 系统 CUDA 与多模型章节加速

2026-12-29，适用 TaleTwill 开发版 Windows x64 和 Linux x86_64。取代[早期 Windows 私有运行库方案](../../../openspec/changes/release-desktop-app/design.md)。旧版下载与 RTX 5070 的验收记录仅适用于当时的版本。

## 为什么显卡支持 CUDA 仍提示下载

旧宿主检查应用私有的 DLL 清单，系统已有 CUDA 也无法满足该检查。旧推理进程还限定计算能力 12.0、单个 Kokoro 模型和固定采样率。TaleChime 可以加载其他后端，但桌面 CPU 进程和独立的 CUDA 进程有各自的编译特性和设备目录。只改界面或放宽设备判断无法补齐缺少的内核、模型与音色处理。

## 当前职责

- 用户安装 NVIDIA 驱动及 CUDA Toolkit 13.0.2。应用只检查系统运行库。Windows 检查 Program Files 下 CUDA v13.0 的 bin 和 bin/x64，Linux 检查 /usr/local 下的标准 CUDA lib64 及系统库目录。非标准安装目录未覆盖。私有安装文件留在原处。只有 TaleChime 构建独立引擎需要 CUDA 编译工具链。
- [显卡检测](../../../src-tauri/src/engine/cuda/driver.rs)使用 TaleChime SDK 导出的[架构表](https://github.com/yexiyue/talechime/blob/c29745a1c41819834b7ac67966060e058346f9f9/crates/talechime/src/isolated/targets.json)。TaleChime 按目标编译 Candle 内核并核对嵌入的 PTX 标记。桌面端核验构建证明和归档内容。计算能力 8.6 和 8.9 使用 86，12.0 使用 120。多个兼容设备选择显存最大者，按 UUID 限制进程可见设备。
- TaleChime 独立程序负责协议 v4、模型目录、Engine 生命周期、参考安装、推理和浮点 PCM 管道交付。cuda-tts 组合七组已有后端。IndexTTS 2.5 复用引擎已有的 indextts-cuda-cudnn 特性。每个架构分别构建普通 CUDA 和 cuDNN 程序，独立动态链接，共用同一入口和协议。cuDNN 缺失或自检失败时，普通模型仍可使用 CUDA，新的 IndexTTS 任务保留 CPU 路径。
- [桌面宿主](../../../src-tauri/src/engine/cuda/host.rs)管理用户偏好、进程路径、关闭、取消和故障分类。只有模型出现在进程目录、已启用且符合显存预算时，新任务才优先使用 CUDA。章节路由取桌面资源目录和进程能力的交集。例如 VoxCPM2 可使用 Q8_0，实验版 2b-bf16 仅在 CUDA 构建注册，当前 CPU 宿主无法管理该变体。目录探测未加载全部权重，不能证明每个模型都能完成合成。
- [章节执行](../../../src-tauri/src/chapter_audio/execution.rs)通过[统一的执行接口](../../../src-tauri/src/engine/render.rs)共用预置音色、参考指纹、计划文本、风格和可用的回读策略。宿主选择冻结参考后只发送私有暂存区内的音色 ID 和资产摘要，避免在子进程重新解析工程。续跑与重录保留冻结设备类型和资源身份。失败不会改写已采用的录音。音色试听复用独立进程与参考安装，文字设计继续使用本地引擎的设备目录。

## IndexTTS 依赖

2026-12-29，普通 CUDA 卷积在 IndexTTS 有跨步布局限制。使用 TaleChime 的 cuDNN 路径保留既有推理实现。构建采用 Candle 02188fc、cudarc 0.19.10 和 [NVIDIA cuDNN 9.21.0 的 CUDA 13 组件清单](https://developer.download.nvidia.com/compute/cudnn/redist/redistrib_9.21.0.json)，仅供编译和链接，安装包不带运行库。用户可按 [Windows](https://docs.nvidia.com/cudnn/installation/backend/windows/) 或 [Linux](https://docs.nvidia.com/cudnn/installation/backend/linux/) 指南安装完整 cuDNN 9 运行库。应用检查 Windows 标准 NVIDIA/CUDNN/v9.x 下的 bin、CUDA 目录和 Linux 系统库目录。仅找到主库仍需通过引擎卷积自检。按进程目录选择模型，不把可选进程加载失败报告为驱动异常。

[本地回归与待验矩阵](../../../openspec/changes/unify-cuda-inference/validation.md)分开记录模拟、原生构建及显卡实测证据。

## 取消与恢复

2026-12-29，Windows 和 Linux 独立进程（v3 的 WAV 交接已由下文 v4 取代）。丢弃等待启动或读取 WAV 的异步任务无法停止已开始的阻塞操作。取消仅打断管道通信，等启动和文件读取结束，进程退出后清理暂存目录及释放章节许可。引擎对协议异常和断管同样执行关闭，WAV 使用缓冲写入。探测与安装共用更新准入锁。

恢复和重录时，已有探测快照可能早于运行库或显卡变化。连续收听先按模型和引用识别可续跑任务，写入前重新核对冻结设备、实时目录和显存预算。验证范围见[回归与真机清单](../../../openspec/changes/unify-cuda-inference/validation.md)。

## 2026-12-30 Windows 复检与试听

v0.3.5 在 Windows 11 收到安装 cuDNN 后仍未识别的反馈。[官方 ZIP 说明](https://docs.nvidia.com/cudnn/installation/backend/windows/)要求把 DLL 复制到 `C:\Program Files\NVIDIA\CUDNN\v9.x\bin`，这一布局已被旧版覆盖。图形安装器还可选择目标 CUDA。旧实现只接受两段版本号、固定的 13.0 子目录和首个匹配。无法从旧报告确定实际安装位置。v0.3.7 的[检测](../../../src-tauri/src/engine/cuda/runtime.rs)按数字枚举 9 系列版本及 13 系列子目录，包含 x64 和 CUDA 安装目录。每次检查重新读取磁盘，失败后继续检查其余候选。不从用户 PATH、工作目录或虚拟环境加载 DLL。

v0.3.5 的 MOSS CUDA 在推理返回后两次报告 `output_failed`。该枚举合并了 PCM 校验与临时文件写入错误，不能确定哪一步失败。协议 v4 取消输出文件，按序号和声明样本数读取小端 f32。接收前检查大小，接收时校验有限值。读取时若取消，丢弃整个会话。非法格式和超限分别返回 `invalid_pcm`、`audio_limit`。参考安装仍限于私有暂存区。

原音色试听直接加载宿主引擎，旧错误报告未记录设备和模型，不能归因于 CUDA。v0.3.7 在[资源快照](../../../src-tauri/src/engine/commands.rs)投影已确认且显存足够的设备，独立进程复用[章节和试听共用的推理接口](../../../src-tauri/src/engine/render.rs)。只对试听使用用户所选的设备，不改变已绑定的音色、旧录音或文字设计。见[验证记录](../../../openspec/changes/unify-cuda-inference/validation.md)。

同日，v0.3.6 [Linux 构建](https://github.com/yexiyue/taletwill/actions/runs/52565270007)在 Rust 1.99 报 E0477。轮询回调使用 `AsyncFnMut` 捕获借用的应用句柄，导致上层 Tauri 命令无法满足 `Send`。Mac 生产路径不调用检测，原本只跑单项异步测试不会触发约束。改为 `FnMut(T) -> F` 且 `F: Future + Send`，并在[宿主测试](../../../src-tauri/src/engine/cuda/host.rs)编译期断言完整检查可放入跨线程任务。该断言在 Mac 的旧实现上复现编译错误。

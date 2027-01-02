# 桌面推理组件与设备实测

2027-01-02，适用于开发版。来源见[构建锁定](../../../.github/desktop-build.json)、[独立进程](../../../src-tauri/rocm-worker/src/main.rs)、[设备准入](../../../src-tauri/src/engine/rocm.rs)和[指标说明](../../posthog-release.md#推理性能)。

## 构建和选择

TaleChime 02e30e86ae35 和 Candle 4c273d3c8608 用于宿主及可选 AMD 组件。CUDA 的普通及 cuDNN 工件仍固定在 c29745a1c418，使用隔离协议 v4。只有新的可验证 CUDA 工件就绪后才更新该锁定。运行统计按不同引擎版本拆分。

- 默认编译 Qwen、VoxCPM2、OmniVoice 的 Vulkan 路径。向导和朗读设置共享[选择控件](../../../src/components/models/acceleration-control.tsx)与[宿主策略](../../../src-tauri/src/engine/acceleration.rs)。首次请求检测，手动重检清空模型能力缓存。新章节和试听按模型优先原生加速，其次 Vulkan，最后 CPU。手动偏好跨重启保留，目标不可用时暂用 CPU。已冻结的计划保留原设备。
- Metal 与 Vulkan 的[矩阵自检](../../../src-tauri/src/engine/probe.rs)运行在独立子进程，超时 15 秒。Vulkan 限定独显及 Mac 集成 GPU，拒绝软件设备。普通 F32 矩阵可能在独显尚未加载量化权重时回到主机，故仅在自检进程启用原生着色器，核对调度增量、主机回退计数和计算结果。该检查不保证大模型显存充足或第三方驱动稳定。
- Windows 主包保留 CPU 与 Vulkan。向导和设置共用安装入口，未点击安装不会下载原生组件。NVIDIA 按架构选程序，复用默认位置的兼容系统库，缺少时从厂商下载。cuDNN 可选，需先装 CUDA，移除顺序相反。AMD 先准备 HIP 和数学库，子进程选卡后仅下载对应架构的数据，页面展示下载量上限。
- ROCm 检测在子进程内选择支持且显存最大的独显。核显、架构缺失、模型或文本修订不符、未达显存门槛均不准入。已冻结的 ROCm 任务需要原设备通过检测才能继续。
- 私有 DLL 与程序共置，子进程拥有独立的库搜索路径，只有 ROCm 子进程设置私有 ROCM_PATH。驱动仍由用户维护。探测与实际加载共用协议检查，显存仍可能不足。设备序号和 PCI 标识不进入统计。

## Windows 组件交付

构建机准备与目标匹配的 Core SDK，设置 `ROCM_PATH` 和逗号分隔的 `CANDLE_ROCM_ARCHS`。从 src-tauri 执行 `cargo build --locked --release -p taletwill-rocm --features hip`。在已配置 SDK 的环境运行 `taletwill-rocm.exe --select` 检查独显序号、字节数和 gfx 架构。单独编译宿主，避免对整个工作区启用全部特性。

Windows 发行流水线锁定 AMD Core SDK 10.2.0 和 SHA-256。构建机独立编译推理程序与 rocBLAS 自检程序，已验证的 TaleChime CUDA 与 cuDNN 程序按架构拆包。程序 ZIP 与安装包同版托管于 GitHub Release。构建时通过 TALETWILL_GPU_CATALOG 将下载地址、长度、归档与程序摘要写入宿主。未提供清单的本地构建不提供下载。Linux 保留原有方式。

[组件模块](../../../src-tauri/src/engine/components.rs)负责操作互斥、取消和统计。catalog 选择设备及版本，archive 校验归档并按允许列表解包，install 在同卷临时目录试运行并替换。运行库直接取自[厂商固定清单](../../../src-tauri/src/engine/components/runtime.json)，无需 Python。更换组件版本时校验程序和运行库修订。失败保留原目录，移除仅作用于应用私有目录。v0.3.13 及更早版本修复会重新下载。v0.3.14 的恢复规则见下文。

## 验证边界

Mac M4 Pro 的开发构建从 TaleTwill 试听入口共用的 RenderEngine 调用真实模型。设置 `TALETWILL_HUB_CACHE` 指向已准备的资源，`TALETWILL_TEST_GPU` 设为 metal 或 vulkan，运行 `cargo test --locked --lib local_gpu_first_pcm -- --ignored --nocapture`。Vulkan 需配置加载器与 ICD。Qwen 0.6B CustomVoice、VoxCPM2 Q8（固定 cg-v1-m-clear）、OmniVoice 两个设备均验证非空、有限、非静音 PCM 和首块时间。两个进程有并行区间，单句调试结果不作性能排名或人工听评。

Windows 设置页和向导的浏览器夹具覆盖中英文、安装、取消、失败重试和移除。真实厂商归档通过摘要和解包测试。Windows 已用清单中的 Core 包完成五架构调试构建和无设备检查。RTX 5070 已验证系统和私有 CUDA 运行库的独立进程自检，见[验证记录](../../../openspec/changes/integrate-gpu-inference-metrics/validation.md)。仍需验证发行安装包在无 SDK 机器上的完整流程、AMD 独显选卡、三个模型的试听和续跑、音质与实际遥测。历史 TaleChime CLI 的 Radeon 数据不能代替桌面验收。

## 2027-01-02 · Windows 组件下载反馈

v0.3.12 在已有 CUDA 13 系统库的 RTX 5070 上仅需下载 48.8 MB 推理程序。旧页面在自检成功后仍显示 828 MB 上限和修复操作，容易被理解为中断。Windows 上核对了推理程序摘要与所需系统库，匿名安装事件的下载量也与此路径一致。

[组件清单](../../../src-tauri/src/engine/components/catalog.rs)结合版本、程序文件与设备自检判定就绪。向导和设置共用[组件行](../../../src/components/models/inference-components.tsx)，下载前分列 NVIDIA 程序和可选运行库大小，ROCm 在选卡前仅给上限。进度条按当前归档计量，多份运行库标序号，解压和自检单独显示。统计仍累计整个任务的实际网络字节。浏览器模拟覆盖状态转换，不能代替安装包实机验收。

## 2027-01-02 · Windows 组件恢复与独显预检（v0.3.14）

v0.3.13 有两次 ROCm 安装在下载 975,145,761 字节后选卡失败。该值等于程序、HIP 核心与数学库的大小之和。旧入口检查 AMD 厂商号，HIP 则排除核显。旧下载文件和临时安装同寿命，失败会一并删除。

- [适配器探测](../../../src-tauri/src/engine/components/adapter.rs)动态读取 DXCore 图形设备的厂商和集成属性。RTX 5070 与 AMD 核显混合机器实测返回无 AMD 独显。属性不可读才回退到注册表并提示不确定性。HIP 进程仍负责最终选卡，不使用图形 API 的序号启动 HIP。
- [传输](../../../src-tauri/src/engine/components/transfer.rs)在应用缓存目录按组件、归档 SHA-256 保存数据。续传检查 Content-Range、长度和最终摘要。缓存损坏只丢弃对应文件。完整归档在解压前重新校验。下载速率只采样网络数据。
- [解包](../../../src-tauri/src/engine/components/archive.rs)记录归档对应的文件和摘要。后续更新或修复仅从相同归档修订复用满足允许列表和摘要的文件，程序还须符合发布清单。旧安装无记录时按需重新获取。所有准备工作仍在同卷临时目录，自检和替换前不改写原目录。
- [缓存](../../../src-tauri/src/engine/components/cache.rs)在成功后回收，失败、暂停和取消保留。启动及空闲查询时按文件最后修改时间清理超过七天的下载。存储设置可清理选定组件，操作期间拒绝清理。缓存与模型、已安装程序及工程数据独立。
- 本地 HTTP 测试模拟支持续传、忽略 Range、错误范围、416、坏前缀及断网重验。浏览器覆盖暂停、取消、保留和清理。尚未用新版签名安装包在 Radeon 上完成真实 HIP 选卡和推理。

# Windows 和 Linux 推理组件复用

2026-12-29，适用于 v0.3.4 之后的开发分支。[正式版旧任务](https://github.com/yexiyue/taletwill/actions/runs/52451371607/job/162258392146)中单个 Windows GPU 程序和宿主分别编译 45 分 37 秒和 31 分 18 秒。开发版已有两种架构和两套动态依赖，顺序编译会继续延长等待。两次调用并不等于两次全量重编，不能按程序个数外推提速。

## 2026-12-29 独立交付 GPU 引擎

旧程序反向链接整个桌面库，任何 Rust 业务变化都会使缓存失效。现由 [TaleChime](https://github.com/yexiyue/talechime/blob/c43a48ea3f9ccf49b29c035f1c0f6623838229cf/docs/development.md#gpu-引擎交付) 持有协议、架构表、独立程序、编译工具链和发行。普通 CUDA 和 cuDNN 分开链接，避免可选依赖影响 CPU 主程序与其他 CUDA 模型。桌面侧已删除原生进程编译和归档缓存维护。

[桌面发版](../../../openspec/changes/release-desktop-app/operations.md#标签打包与手动维护)独立锁定 SDK 和 GPU 程序，校验构建证明、平台与程序摘要。兼容性由明确的协议版本约束。新流程不接受旧的桌面归档。首版组件未发布时拒绝生成缺件的安装包。开发分支的脚本测试和实机验收分别记录在[验证记录](../../../openspec/changes/unify-cuda-inference/validation.md)。

### 首个正式组件

2026-12-29，[引擎发行](https://github.com/yexiyue/talechime/releases/tag/gpu-c43a48ea3f9ccf49b29c035f1c0f6623838229cf)采用协议 v3，核对资源和文本处理修订，音色库留在宿主，随引擎交付许可证。桌面 CI 核对 SDK 源码中的协议版本和架构表。协议 v2 的试构建只作历史记录。

### 独立引擎首次试构建

[原生试构建 52499597297](https://github.com/yexiyue/talechime/actions/runs/52499597297) 在 20 分 03 秒内并行产出四个归档，每个归档含普通 CUDA 和 cuDNN 两个程序。耗时从各任务启动算到完成，包含环境准备和上传。

| 平台 | sm_86 | sm_120 |
| --- | --- | --- |
| Windows x64 | 19 分 51 秒 | 18 分 20 秒 |
| Linux x64 | 10 分 04 秒 | 10 分 05 秒 |

这些任务只在 TaleChime 构建引擎时运行。试构建跳过发布，不能据此确认正式来源证明或实机 CUDA 推理。

### 桌面发版实测

[v0.3.5 正式包复验](../../../openspec/changes/unify-cuda-inference/validation.md#v035-正式包复验)记录了预编译组件首次投入使用的结果。Windows 取包验签仅用 14 秒，构建安装包并签署更新的耗时比 v0.3.4 缩短约 45%。本轮 macOS 运行器排队后重试，整次发布耗时约 79 分钟，仍需后续版本观察常规耗时。

## 历史数据

以下数据来自已替代的桌面编译方案，不能代表新工作流耗时。

### 2026-12-29 原生 CI 验证

在同一提交 [94fc801e](https://github.com/yexiyue/taletwill/commit/94fc801e1845f955ebb6293666bbb1d12fd4c564) 上先运行分支推送检查，再手动触发同一原生工作流。记录从 GitHub 创建运行到完成的时间，包含 CPU 主程序、组件与打包。首轮要求重新生成推理组件，部分 Cargo 依赖已有缓存。复跑同时受 CPU 缓存和机器负载影响，不能将全部差值归于 GPU 复用。

| 平台 | 首轮 | 同提交复跑 | sm_86 / sm_120 复用任务 | 结果 |
| --- | --- | --- | --- | --- |
| Windows 2022 x64 | [66 分 29 秒](https://github.com/yexiyue/taletwill/actions/runs/52477821715) | [18 分 30 秒](https://github.com/yexiyue/taletwill/actions/runs/52490154903) | 36 秒 / 30 秒 | 两轮 NSIS 组装均通过 |
| Ubuntu 24.04 x86_64 | [26 分 48 秒](https://github.com/yexiyue/taletwill/actions/runs/52477821580) | [10 分 09 秒](https://github.com/yexiyue/taletwill/actions/runs/52482410756) | 21 秒 / 29 秒 | 两轮 AppImage 解包、依赖及无 GPU 启动均通过 |

复跑时四个架构任务都跳过了工具链安装与两次编译。真实验证覆盖同提交跨运行复用，单改版本号的复用规则仅做离线测试。未执行新标签发布、跨渠道验签、Windows 安装和真实显卡推理。

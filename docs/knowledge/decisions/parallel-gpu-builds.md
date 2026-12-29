# Windows 和 Linux 推理组件复用

2026-12-29，适用于 v0.3.4 之后的开发分支。[正式版旧任务](https://github.com/yexiyue/taletwill/actions/runs/52451371607/job/162258392146)中单个 Windows GPU 程序和宿主分别编译 45 分 37 秒和 31 分 18 秒。开发版已有两种架构和两套动态依赖，顺序编译会继续延长等待。两次调用并不等于两次全量重编，不能按程序个数外推提速。

## 2026-12-29 交付流程调整

- 旧版每次推送都跑原生构建，标签缺少组件时还要现场编译。现改为[手动准备](../../../openspec/changes/release-desktop-app/operations.md#标签打包与手动维护)。独立编译仍按平台、架构并行，普通 CUDA 和 cuDNN 共享同架构依赖。新归档保存 90 天。标签只消费已准备的程序，缺件直接失败。宿主每个平台只做一次 Tauri 构建，采用 ThinLTO 和 16 个代码生成单元。
- [组件脚本](../../../.github/scripts/gpu_components.py)保留原始生产指纹和版本归零规则，按原提交复算。只接受同仓库 develop 或 main 成功的手动维护运行，以及此前两个原生 push 工作流，要求提交属于本次历史。下表中的旧归档于 2027-01-12 到期。
- GPU 程序链接桌面 Rust 库。打包时单独比较 src-tauri、crates、.cargo、引擎和工具链固定配置、CUDA 安装脚本。单改版本号、前端和发版流程可复用。新增原生输入时需同步维护指纹。构建规则改变且旧产物不再适用时，更新固定配置并重新准备。
- 校验 GitHub 归档摘要、文件列表、原始运行、各程序摘要和 PTX，复原 Linux 执行位。宿主使用本次版本、渠道、公钥和 WebView。标签流程不安装 CUDA 工具链。

## 验证边界

[脚本测试](../../../.github/scripts/test_gpu_components.py)覆盖来源、输入变化、文件完整性、架构与缺件拒绝。以下记录来自旧工作流，不能代表新标签耗时。新签名包和真实 GPU 合成另验。

### 2026-12-29 原生 CI 验证

在同一提交 [94fc801e](https://github.com/yexiyue/taletwill/commit/94fc801e1845f955ebb6293666bbb1d12fd4c564) 上先运行分支推送检查，再手动触发同一原生工作流。记录从 GitHub 创建运行到完成的时间，包含 CPU 主程序、组件与打包。首轮要求重新生成推理组件，部分 Cargo 依赖已有缓存。复跑同时受 CPU 缓存和机器负载影响，不能将全部差值归于 GPU 复用。

| 平台 | 首轮 | 同提交复跑 | sm_86 / sm_120 复用任务 | 结果 |
| --- | --- | --- | --- | --- |
| Windows 2022 x64 | [66 分 29 秒](https://github.com/yexiyue/taletwill/actions/runs/52477821715) | [18 分 30 秒](https://github.com/yexiyue/taletwill/actions/runs/52490154903) | 36 秒 / 30 秒 | 两轮 NSIS 组装均通过 |
| Ubuntu 24.04 x86_64 | [26 分 48 秒](https://github.com/yexiyue/taletwill/actions/runs/52477821580) | [10 分 09 秒](https://github.com/yexiyue/taletwill/actions/runs/52482410756) | 21 秒 / 29 秒 | 两轮 AppImage 解包、依赖及无 GPU 启动均通过 |

复跑时四个架构任务都跳过了工具链安装与两次编译。真实验证覆盖同提交跨运行复用，单改版本号的复用规则仅做离线测试。未执行新标签发布、跨渠道验签、Windows 安装和真实显卡推理。

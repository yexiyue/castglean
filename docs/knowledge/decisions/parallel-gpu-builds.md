# Windows 和 Linux 推理组件复用

2026-12-29，适用于 v0.3.4 之后的开发分支。[正式版旧任务](https://github.com/yexiyue/taletwill/actions/runs/52451371607/job/162258392146)中单个 Windows GPU 程序和宿主分别编译 45 分 37 秒和 31 分 18 秒。开发版已有两种架构和两套动态依赖，顺序编译会继续延长等待。两次调用并不等于两次全量重编，不能按程序个数外推提速。

## 决定

- [按架构并行](../../../.github/workflows/desktop-workers.yml)，同一架构内复用依赖。按操作系统、宿主用途或 GPU 架构、Rust、CUDA 和 cuDNN 区分 Cargo 缓存。依赖缓存可以回退，最终程序要求精确匹配。保留原有发布优化参数。分支首次缺少产物时会占用更多并行构建机。
- [GitHub 的缓存范围](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)限制标签读取 develop 的缓存。[组件脚本](../../../.github/scripts/gpu_components.py)通过 Actions 归档跨运行传递已完成的程序。只信任同仓库 develop、main 分支的成功 push，限定原生工作流并验证来源提交属于当前历史。归档保存 14 天，不把复用后的副本当成新来源。
- GPU 程序仍链接桌面 Rust 库。指纹纳入整个 src-tauri、crates、引擎固定提交、工具链、架构、构建脚本和相关工作流。仅在一次性 GPU 工作区统一三个应用版本字段，同时使用同一规则计算指纹。这样单改发版号或前端可以复用，修改 Rust 或锁定依赖会重建。若新增路径依赖或构建期输入，必须同步扩展指纹。
- 下载时对照 GitHub 的归档摘要、完整文件列表、原始生产运行及每份程序的摘要与 PTX。缺件、损坏或过期会在准备阶段触发重建。打包阶段遇到身份不符立即停止。宿主从不跨运行复用，标签、公钥、WebView 摘要、提交、运行号及程序摘要均需一致。

## 验证边界

本地用[测试](../../../.github/scripts/test_gpu_components.py)覆盖跨架构、跨平台、版本变化、来源限制、错误摘要、PTX、恢复中断、执行权限与跨运行宿主。普通 CI 不访问签名私钥，不创建标签。最终提速需按相同平台区分冷构建、复用构建、排队和签名耗时。正式签名发布与真实 GPU 合成另验。

### 2026-12-29 原生 CI 验证

在同一提交 [94fc801e](https://github.com/yexiyue/taletwill/commit/94fc801e1845f955ebb6293666bbb1d12fd4c564) 上先运行分支推送检查，再手动触发同一原生工作流。记录从 GitHub 创建运行到完成的时间，包含 CPU 主程序、组件与打包。首轮要求重新生成推理组件，部分 Cargo 依赖已有缓存。复跑同时受 CPU 缓存和机器负载影响，不能将全部差值归于 GPU 复用。

| 平台 | 首轮 | 同提交复跑 | sm_86 / sm_120 复用任务 | 结果 |
| --- | --- | --- | --- | --- |
| Windows 2022 x64 | [66 分 29 秒](https://github.com/yexiyue/taletwill/actions/runs/52477821715) | [18 分 30 秒](https://github.com/yexiyue/taletwill/actions/runs/52490154903) | 36 秒 / 30 秒 | 两轮 NSIS 组装均通过 |
| Ubuntu 24.04 x86_64 | [26 分 48 秒](https://github.com/yexiyue/taletwill/actions/runs/52477821580) | [10 分 09 秒](https://github.com/yexiyue/taletwill/actions/runs/52482410756) | 21 秒 / 29 秒 | 两轮 AppImage 解包、依赖及无 GPU 启动均通过 |

复跑时四个架构任务都跳过了工具链安装与两次编译。真实验证覆盖同提交跨运行复用，单改版本号的复用规则仅做离线测试。未执行新标签发布、跨渠道验签、Windows 安装和真实显卡推理。

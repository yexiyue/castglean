# 桌面分发验证

> 2026-12-27 起，旧平台证书门槛及逐版证书例外均已废止，现行规则见[发行规格](specs/desktop-distribution/spec.md)。稳定版和候选版都使用 macOS 临时签名且不公证、Windows 未签名。正式更新签名及精确标签准入仍强制执行。v0.3.0 和 v0.3.1 分别获准直接发布并披露未完成的实机验收，授权不延续到后续版本。

## 2026-12-31 稳定版 0.3.11

仅本版获准在保留自动检查和正式更新签名的前提下直接发稳定版。见[反馈图片验收](../add-support-images/validation.md)和[发行说明](../../../.github/release-notes/v0.3.11.md)。三个平台的安装包实机首启、单章制作、系统剪贴板、原生拖放、原地升级及 NVIDIA 真机推理仍未验收。

## 2026-12-29 稳定版 0.3.5

本版获准直接发布，发行说明披露未完成的实机验收。预编译引擎来源、三平台正式包、更新清单及验收边界见[交付记录](../unify-cuda-inference/validation.md#首发组件与-v035)。

## 2026-12-28 稳定版 0.3.1

[TaleTwill 0.3.1](https://github.com/yexiyue/taletwill/releases/tag/v0.3.1) 首次提供 Linux x86_64 AppImage，停止生成旧名安装包和旧更新清单。候选渠道由发布脚本测试覆盖，本版只发布了稳定包。三平台文件摘要、更新签名、安装包图标、启动检查与实机未验项见[交付记录](../ship-taletwill-031/validation.md)。

## 2026-12-27 稳定版 0.2.0

[公开发行](https://github.com/yexiyue/castglean/releases/tag/v0.2.0)对应 CastGlean `9bc8b30f29479b388d41cc58a8867ed1823a84af`，引擎固定 TaleChime `c9c5f21515aca0332a6121889e6fea8ddb0517ed`。[发行工作流](https://github.com/yexiyue/castglean/actions/runs/52030993889)前两次未分配到 Apple Silicon 构建机，在同一运行中仅重试 macOS 和下游任务，保留已验证的 Windows 与前端产物。

- 发行人单独批准该标签沿用首版的系统签名例外，正式签名环境只新增精确标签。macOS 临时签名且未公证，Windows 未做 Authenticode。下载页列出系统拦截风险，正式更新密钥与候选密钥分离。后续稳定版仍需平台证书。
- 本地通过 21 项发布脚本测试、275 项前端单测、生产构建和分发规格校验。默认宿主与 CUDA worker 的常规依赖树未发现调试桥。Windows 托管环境安装及官方音色目录检查通过。
- 公开后逐项下载并核对 10 份资产，复核 GitHub 摘要、SHA256SUMS、双平台构建身份、Latest 更新源、签名版本和两份更新签名。未做 0.1.0 原地升级、工程回读、全新机器、最低系统及 CUDA 真机验收。
- GitHub OIDC 实际上传 33 个前端分块的映射。发布后按 GitHub 发布时间创建并回读唯一项目标注。尚未验证线上脱敏异常的堆栈还原。

## 2026-12-20 首个稳定版 0.1.0

### 公开交付

[0.1.0](https://github.com/yexiyue/castglean/releases/tag/v0.1.0) 于 2026-12-20 06:05 UTC 公开，发行提交为 [`0c58e118`](https://github.com/yexiyue/castglean/commit/0c58e11807954e759116ca5500473f38e1e46462)。[发布流水线](https://github.com/yexiyue/castglean/actions/runs/50584016601) 构建两平台成品，汇总时验证两个更新签名，发布前检查草稿文件和摘要，发布后匿名回读 Latest 更新清单与公开资产。见[构建清单](https://github.com/yexiyue/castglean/releases/download/v0.1.0/build-manifest.json)和[摘要](https://github.com/yexiyue/castglean/releases/download/v0.1.0/SHA256SUMS)。

| 平台 | 本次发布流水线覆盖 | 尚未验收 |
| --- | --- | --- |
| macOS Apple Silicon | DMG、临时签名、更新归档和正式更新签名 | 未做 Developer ID 签名或公证。首版成品的 Gatekeeper 提示、干净安装、更新和章节制作未另测 |
| Windows x64 | 托管 Windows 2022 将当批 NSIS 安装到临时目录，检查桌面宿主、CUDA worker 和许可，启动 WebView2 打开 22 声目录，更新签名通过 | 无平台签名。SmartScreen、缺少 WebView2、真实 CUDA 设备与首版成品的章节制作未另测 |

最后一次修改让同章旁白预检随工程绑定更新。修正测试桩后，Chromium 先复现旧音色，修复后 Chromium 与 WebKit 专项通过。上一提交的完整浏览器套件在 238 项通过后主动停止，未跑完。首发仅跟随发布流水线，没有追加独立的安装、试听或更新实测。下个稳定版从 0.1.0 验证原位升级、工程数据回读、运行库复用与异常恢复。

### 发行前验证

- 应用、前端、Tauri 配置和 Cargo 锁文件均为 0.1.0。[引擎提交](https://github.com/yexiyue/talechime/commit/98d3f3870d385d214ebba2603b6c82eeeb0a721b)通过 [CI](https://github.com/yexiyue/talechime/actions/runs/50571437868) 与 [macOS、Ubuntu、Windows 性能契约测试](https://github.com/yexiyue/talechime/actions/runs/50571437796)。性能契约不包含本批听感验收。
- 稳定环境的标签准入仅为 `v0.1.0`。正式更新公钥摘要固定于 [desktop-build.json](../../../.github/desktop-build.json)，与候选公钥不同。两个更新目标均要求签名版本匹配。首版平台签名例外、安装拦截风险及未测范围见[发布说明](../../../.github/release-notes/v0.1.0.md)。
- Python 发布脚本共 11 项测试通过，包含调试配置隔离、测试密钥的原件与改动件检查、错误版本、错平台、缺失或改变的文件、跨渠道公钥、错误目标链接、签名不符及首版后的平台证书恢复。actionlint 检查通过，1.7.12 对已有并发字段 `queue` 的诊断单独排除。
- 首发准备期间，前端单元测试 181 项通过。中文和英文各 2,981 条文案，英文缺译为零。离线导入相关的 Chromium 与 WebKit 各 13 项通过。实际参考音色、回读分歧和设备限制单列于[音色发行核验](../add-official-voice-packs/first-edition.md)。
- 离线导入修复后 macOS 上 Rust 宿主库 710 项通过、26 项默认忽略。另显式运行真实目录下载与缓存复用。格式、Specta 绑定、模型注册、全目标 Clippy 与 rustdoc 均通过。Windows 装包的目录检查脚本已在 Chromium 测试宿主通过，实际 WebView2 验证单列。

### 开发桥隔离

- macOS arm64、Windows x64 默认目标以及 Windows 的 `cuda-worker` 依赖树均无调试桥。开发配置单独启用插件。两平台 RC.16 曾包含调试权限字符串，未据此推断存在监听。
- macOS 26.6.2 隔离目录下以同一前端分别构建两份调试包，均通过本机签名结构检查。开发窗口的回环监听 PID 与启动进程一致，能连接并通过页面执行读取 22 声。常规窗口未发现 TCP 监听、桥命令或插件实现标记。用系统辅助功能进入官方音色，核对 22 个试听入口、非商业用途提示，再打开「晚风」制作结果并确认当前版本与导出 WAV 入口。

## 历次本地检查

- 发布与 Windows 原生构建工作流通过 actionlint。Python 发布与 CUDA 准备脚本通过语法检查。
- 使用临时 Tauri 测试签名密钥签署三个小型模拟包。汇总生成 macOS、Windows CPU 和 Windows CUDA 三个清单入口，确认 CUDA 指向独立资产。同步修改包和构建摘要后，Minisign 校验仍拒绝篡改包。
- macOS 库 Clippy、Specta 导出和 Lingui 严格编译通过。隔离提交基线上的更新目标、安装互斥两项 Rust 测试及前端生产构建通过。Chromium 更新夹具验证下载后的安装先被活动任务拦截，任务结束后用户可再次确认安装。
- 当前工作区通过 TypeScript、前端生产构建、100 项前端单测、Lint（14 条既有样式排序警告）、Rust fmt、全目标 Clippy、rustdoc 和 OpenSpec 严格校验。Rust 库 473 项通过、12 项忽略，另有 2 项集成通过、2 项忽略。更新及设置草稿退出保护的两项 Chromium 回归通过。

## GitHub Actions 原生构建

- [首次运行](https://github.com/yexiyue/castglean/actions/runs/45785303917)暴露 PowerShell 参数传递和 CUDA 网络安装器失败。改用参数数组传递原生 CLI 分隔符。
- [第二轮 Windows CPU job](https://github.com/yexiyue/castglean/actions/runs/45786195859/job/139793441902)通过，Windows x64 原生编译与链接生成 `castglean.exe`。同轮 CUDA 本地安装器仍失败，未进入编译。
- [NVIDIA ZIP 方案运行](https://github.com/yexiyue/castglean/actions/runs/45787311182)使用固定发布清单和组件 SHA-256 准备工具链，CPU 再次通过。CUDA 完成内核编译，链接暴露 Candle 的 `MT_StaticRelease` 与 ONNX Runtime 的 `MD_DynamicRelease` 冲突（LNK2038）。下一轮采用 `/MD` 并先检查 CUDA 对象的链接指令。
- [动态 CRT 修复运行](https://github.com/yexiyue/castglean/actions/runs/45791755893/job/139812265963)通过。NVCC 试编对象的 MSVC 指令为 `MD_DynamicRelease`，完整 Windows x64 CUDA job 编译、链接并生成 `castglean.exe`。此次原生链接检查关闭了 LTO 并使用 16 个 codegen unit。CUDA Toolkit 固定为 13.0.2，计算能力为 120。

## 签名分发边界

三目标 Release 和应用更新实现均已接线并通过本地验证。开发签名夹具覆盖汇总和篡改拒绝，浏览器夹具覆盖确认和活动任务保护。稳定签名环境尚未配置。候选签名环境已配置独立 Tauri 密钥及标签审批。公开预发布、实际装包、候选更新和 NVIDIA 真机合成以对应验收记录为准。

## 候选打包排障

- [RC 1](https://github.com/yexiyue/castglean/actions/runs/45798400199) 和 [RC 2](https://github.com/yexiyue/castglean/actions/runs/45798400591) 的 Windows 打包分别暴露两个问题。NVRTC 通配符匹配了标准 DLL 和 `.alt.dll`。Git Bash 将 GNU `link.exe` 放在 MSVC 链接器前面。已收窄 DLL 文件名匹配，并在 Release 构建步使用 runner 默认 shell。以当前 GitHub 三目标产物为验收依据。
- [RC 7](https://github.com/yexiyue/castglean/actions/runs/45799961059) 安装器使用 [RC 8](https://github.com/yexiyue/castglean/actions/runs/45800076655) 的固定更新源。当前 Release 和 Windows 验收工作流通过 actionlint，构建脚本的 NVRTC 规则通过同时包含标准 DLL 与 `.alt.dll` 的回归检查。

### macOS RC 7 本机构建和原生装包

- macOS 26.6.2 Apple Silicon，CastGlean 提交 `45087c7`。本机使用候选公钥和签名密钥生成 DMG、更新归档及 .sig。安装 DMG 的 SHA-256 为 `18527b98b82c6be402e5c20c3796a79b5022288db541f0a520eceabbe9e98eda`。
- 挂载 DMG 后复制应用到独立验收目录，验证 arm64、ad-hoc 签名和 `com.yexiyue.castglean.rc`，启动后在关于页面确认 `0.1.0-rc.7`。导入合成 TXT 后恢复出两章，样章 SHA-256 为 `076a97603e96ff2f48040f8ec9e7583b3d2cffa57277143b329f82c39a385314`。
- RC 8 更新源尚未公开时，应用显示检查失败。此条为本机构建的装包与数据准备证据，跨版本升级及 GitHub 产物另行验证。

### RC 8 预发布及 macOS 跨版本升级

- [RC 7 Windows](https://github.com/yexiyue/castglean/actions/runs/45799961059) 和 [RC 8 Windows](https://github.com/yexiyue/castglean/actions/runs/45800076655) 的 CPU 与 CUDA NSIS 均生成。两个 macOS runner 在 APPLE_CERTIFICATE 空字符串触发 Tauri 证书导入时失败。同标签 macOS DMG 和更新归档在 Apple Silicon 本机构建，保留独立来源标记。修复提交 `ea222c7` 已从候选构建进程移除 Apple 签名变量，本地回归确认保留 Tauri updater 密钥和密码。
- [汇总运行](https://github.com/yexiyue/castglean/actions/runs/45811931084) 重验两版的安装资产 SHA-256、三个 Tauri 更新签名及签名内的 SemVer，并保留各目标实际来源。RC 7 保留草稿，[RC 8](https://github.com/yexiyue/castglean/releases/tag/v0.1.0-rc.8) 设为 Pre-release。匿名 `latest.json` 正确提供三个独立目标。RC 8 发布 `SHA256SUMS` 文件摘要为 `99dfea6d2f21b646f5ce2a409ce2c6d7a06478afa1a3c7cbfc00bdade1639782`。
- RC 8 DMG SHA-256 为 `e1634e629836e99ad36a53650f2d052e90e9b8b92bab152e5f6e90a0fcee7291`，独立安装的 RC 8 二进制正常启动。重新打开 RC 7 后，从设置发现 RC 8，下载并点击安装重启。原安装路径的 Bundle 版本和启动日志都变为 `0.1.0-rc.8`，关于显示「已是最新版本」，同一测试工程及两章原文可回读。该记录覆盖 macOS 26.6.2 的正常签名更新路径。

### Windows 托管环境跨版本升级

- [Windows CPU 安装升级](https://github.com/yexiyue/castglean/actions/runs/45813402774/job/139886808126) 与 [Windows CUDA 安装升级](https://github.com/yexiyue/castglean/actions/runs/45813402774/job/139886807579) 从对应 RC 7 NSIS 启动真实 Tauri WebView2。两者找到了独立的 RC 8 更新资产，下载并通过签名验证，确认安装后旧进程退出、RC 8 自动启动。两个安装器来自原生 Windows GitHub Actions。
- NSIS 重启后，新进程未继承测试注入的 WebView2 CDP 端口，第二轮验收脚本在重连环节超时。应用自己的启动日志分别记录了 RC 7 和 RC 8。[最终 Windows 验收](https://github.com/yexiyue/castglean/actions/runs/45814366730) 的两个变体均通过。验收确认旧进程退出、同一安装路径上的新进程记录 RC 8、RC 7 的持久数据标记保留，以及 CUDA 运行库仅出现在 CUDA 安装目录。
- Windows 验收使用 GitHub 托管虚拟机。带 NVIDIA 驱动的现有 Windows 验收机离线，无 Toolkit 环境中的 CUDA 真机推理、最低系统与缺 WebView2 的安装路径继续保留为待验项。

### Windows 本机跨版本升级（2026-11-26）

- 验收机为 Windows 11 家庭版 x64（10.0.28000），WebView2 158.0.4370.33，NVIDIA GeForce RTX 5070（驱动 621.40，计算能力 12.0）。使用独立安装路径与候选应用身份，测试工程使用两章合成 TXT。
- CPU 版 RC 7 从 GitHub 草稿下载，安装器 SHA-256 为 `1e6e07e1205f663042ca83ea586fedb9bd1c9ad0773685f8e6fc196227f785c0`。从安装后的应用导入样章，「设置 → 关于」发现 RC 8，手动下载后出现「安装并重启」。确认后旧进程退出，RC 8 在同一安装路径自动启动，PE 版本与启动日志均为 `0.1.0-rc.8`。重开同一工程后两章正文均可读取，CPU 安装目录无 CUDA 运行时 DLL。
- CUDA 版 RC 7 从同一草稿下载，安装器 SHA-256 为 `8bf2e819f746995876a3b5b32d6955054481cd2cac391128954a72ea06107072`。安装后可启动、找到原工程、发现 RC 8。应用内下载进度已观测到 96 MB 以上，切换到通用设置更改主题后，下载仍继续。首轮约 15 分钟后记录响应体读取错误，后续重试记录请求发送错误。应用和安装路径上的版本仍是 RC 7，本机 CUDA 尚无安装、重启和设置回读证据。上述错误发生在下载阶段，未到签名验证与安装阶段。
- RC 8 的 Windows 更新资产为完整 NSIS 安装器，CPU 为 27,551,936 字节，CUDA 为 494,957,980 字节。CUDA 包包含 cuBLAS、cuBLASLt、cuRAND、NVRTC 和 CUDA runtime，其中已安装的 RC 7 `cublasLt64_13.dll` 为 480,401,520 字节。[资产列表](https://github.com/yexiyue/castglean/releases/tag/v0.1.0-rc.8)与[打包规则](../../../.github/scripts/desktop_release.py)可复核这一差异。

### 独立 CUDA 进程可行性（2026-11-26）

- `dumpbin /DEPENDENTS` 确认本机 CUDA RC 7 主程序直接导入 cuBLAS 和 cuRAND，CPU RC 8 主程序无 CUDA 直接导入。将已有的 CUDA TaleChime CLI 复制到隔离目录，清除子进程的 `CUDA_PATH*` 并将 PATH 限于 Windows 系统目录。缺运行库时子进程退出状态为 `0xC0000135`；从已校验的 RC 7 安装复制运行库至隔离目录后，CLI 可启动，Kokoro 模型目录报告可用 CPU 和 CUDA。
- 独立探测进程从同一隔离目录加载 CUDA runtime 和 cuBLAS，使用 RTX 5070 完成 2×2 SGEMM，回读结果为 `[1, 2, 3, 4]`。这覆盖私有目录加载和真实 GPU 算子。本机仍安装 Toolkit，试验只隔离了进程搜索路径。
- 已有 Kokoro 示例二进制要求旧版转换资源，隔离目录下在资源准备阶段退出。随后以锁定的 TaleChime `0812961`、`CUDA_COMPUTE_CAP=120`、`NVCC_APPEND_FLAGS=-Xcompiler=/MD` 重新编译 `kokoro_backend` Release 示例。链接成功并报告 `LNK4098`。主程序集成、组件下载与更新复用均待验收。
- 使用新示例显式选择 Kokoro `1.1-zh-g2pw`、`zf_001` 和 CUDA。资源按锁定引擎的 Hugging Face 清单下载并验证。保留上述子进程搜索路径限制，使用隔离目录中的 RC 7 DLL，在 RTX 5070 上两轮均生成 66,240 个 24 kHz 单声道 PCM 采样，同种子逐位一致；取消后同一引擎重新合成成功。此结果覆盖实际模型推理，不代表无 Toolkit 的干净机器、已签名统一安装包或正式更新已通过。

### RC 9 构建前验证（2026-11-27）

- 新增专用 CUDA worker。Windows 真实进程测试通过 `probe → load → synthesize → shutdown`，宿主客户端验证响应身份和 24 kHz 单声道浮点 WAV。已链接 worker 的直接 CUDA 导入为 cuBLAS 与 cuRAND。Rust 宿主检查、类型绑定导出及前端生产构建通过。
- NVIDIA 原始四个归档共 779,385,407 字节。首轮完整连接读取 NVRTC 响应体时断开，保留约 22 MB。调整为有界分段后从部分文件续传，完整 NVRTC 归档通过固定版本校验并解包。其余大包与整套运行库的就绪、应用内生成和升级复用继续验收。
- 后续实网测试下载并验证四个 NVIDIA 归档，解包后的六个 DLL 均通过固定大小及摘要校验。再次调用准备流程直接复用已校验版本。该轮含续传与网络等待约 22 分钟。
- 本机 RC 9 调试 NSIS 为 83,174,367 字节。装包包含主程序和 CUDA worker，无 CUDA DLL；应用正常启动，模型中心检测并启用已有运行库，样章任务持久化选择了 `cuda`。worker 返回 PCM 后留下 167,084 字节的临时 WAV，但发布失败。Windows 文件刷新需要写权限，发布流程改用可写句柄同步 WAV 后再重命名。修复进入 RC 10。

### RC 10 本机 Windows 调试安装包（2026-11-27）

- 隔离标识 `com.yexiyue.castglean.cuda-qa`，RC 10 NSIS 为 83,247,720 字节，SHA-256 为 `ccd7ce9c0fdad18705619c6e2df983ff34f770767043b6820cc06a56b543a757`。在同一安装目录覆盖 RC 9，安装目录仍无 CUDA DLL。新进程可打开 RC 9 的两章测试工程并复用原应用本地数据下的已校验运行库。
- 重试 RC 9 失败的同一章节任务，持久化记录设备为 `cuda`、状态为 `succeeded`。界面出现播放器并进入播放状态，另存为的 WAV 可解析，规格为 24 kHz、16 位单声道、83,520 帧（3.48 秒），SHA-256 为 `12130f5400f193bf768ed192c2e2aa21102b4b085626cd228faa4760826b14a5`。本轮使用隔离调试 NSIS 手动更新，签名候选应用内升级继续用 GitHub 产物验收。
- RC 10 调试包切回 CPU 后保留已校验的运行库。第二章使用 Kokoro `zf_001` 生成 3.82 秒 WAV，持久化设备为 `cpu`，状态为 `succeeded`。Windows 独立回归确认只读句柄刷新失败，可写句柄发布后保留原数据字节。前端更新状态单测 12 项通过。

### RC 11 发布构建修复（2026-11-27）

- [RC 9 的 macOS job](https://github.com/yexiyue/castglean/actions/runs/45856162061/job/140035072973) 生成并签署更新归档后，Xcode 16.4 的架构校验失败。原调用把二进制路径置于 `lipo -verify_arch` 的架构参数列表尾部。RC 11 使用 Apple 文档给出的 `lipo -archs <binary>` 接口，并要求结果为 `arm64`。统一 Windows 目标的构建清单恢复记录 CUDA 工具链及计算能力，更新第三方组件说明。

### RC 11 架构复查（2026-11-27）

- CUDA 用户偏好仍存于应用本地数据。新任务只有在当前运行库校验、实际探测和启用状态均成立时才选择 CUDA。续跑与重录以原任务设备为准，完成的音频保持可读。打开模型中心时，未启用的 CUDA 不启动探测 worker。
- 归档校验、解包和发布移到阻塞池，发布结束前保持目录写锁。短响应回归验证按已写入的字节偏移续传、最终摘要匹配。离线回归验证复用已校验目录，并拒绝内容被替换的 DLL。
- macOS 宿主库测试 476 项通过、12 项忽略。续跑回归覆盖默认设备变化后仍按原设备匹配。以上验证覆盖设备身份和运行库准备的可移植逻辑，Windows 宿主分支与 NVIDIA 真机仍需原生验证。


## 2026-11-27 Apple Silicon 安装包章节合成

在 Apple M4 Pro、macOS 26.6.2 上构建 arm64 Release DMG，使用独立应用标识 `com.yexiyue.castglean.metalqa20261127` 和本地 ad-hoc 签名。只读挂载 DMG、复制并校验应用签名，从复制后的应用启动。使用隔离工程与共享模型缓存，无调试桥。模型为 Kokoro `1.1-zh-g2pw`、预置音色 `zf_001`，导入自撰 TXT 后以单音色旁白制作第一章。

| 操作 | 观测结果 |
| --- | --- |
| Metal 整章合成 | 在章节音频设置选 Metal。任务记录 `device=metal`、`status=succeeded`。2 个单元新合成，整章 37.09 秒。TaleChime 将显式 Metal 传给 Kokoro 的 Candle Metal 设备。 |
| 整章播放 | 点击「播放整章」，按钮切为「暂停」，WKWebView 的播放位置由 0:00 推进至 0:20。 |
| WAV 导出 | 原生保存对话框写出 890,160 帧、24 kHz、16 位、单声道 PCM。导出 PCM 与整章产物逐采样一致，也与两个单元按序拼接一致。 |
| 切回 CPU | 在同一章改选 CPU 并「生成新版本」。任务记录 `device=cpu`、`status=succeeded`，2 个单元全部重新合成，沿用单元为 0。CPU 版本通过原生保存对话框导出，PCM 与其整章产物一致。 |

首次验收 DMG 的 SHA-256 为 `69e7cea25ddd6f7e9c3244bf91930c34c97b0a019053ad67a1b116d901dd9bb9`。安装最终 DMG 后打开同一工程，从 CPU 重新切到 Metal，新的任务再次合成 2 个单元，沿用单元为 0。最终章节长 37.10 秒，播放计时和原生 WAV 导出均复验通过，导出的 890,400 帧 PCM 与该次整章产物逐采样一致。最终 DMG 的 SHA-256 为 `f388913c76abdca5dd6dd8379a6d4430e03849fbc28b96ed171792367aa84cb9`。

验收覆盖本机安装和技术播放，主观听感、正式签名与公证、最低系统版本和签名候选升级仍由对应任务跟踪。

Rust 宿主库 476 项通过、12 项忽略，Specta 绑定导出与 Clippy 通过。前端 103 项单测通过，相关 Chromium 12 项通过。中英文窄窗口助手布局各有一项居中断言失败，在干净基线 `fa27c08` 上同样偏移 162 CSS 像素。

## 2026-12-02 RC 13 Windows 发布构建超时

Windows 发布 job 先以 Release 配置构建 CUDA worker，再构建 CPU 宿主和 NSIS 安装包。RC 13 首次运行的 worker 编译耗时 37 分 25 秒，CPU 宿主仍在构建时触及 job 的 65 分钟上限。macOS 产物已上传，汇总和发布因 Windows 超时而跳过。后续标签的 Windows 发布构建预算调整为 100 分钟，macOS 仍为 65 分钟。[Windows 首次构建日志](https://github.com/yexiyue/castglean/actions/runs/46904088664/job/143541485091)

## 2026-12-03 RC 14 发布后复核未执行

[RC 14 运行](https://github.com/yexiyue/castglean/actions/runs/47007863524)的 Windows、macOS 构建和草稿汇总通过。publish 任务先把草稿公开为 Pre-release 并比对 `latest.json`，随后在复核用的 `mkdir public` 处退出：目录名与仓库内 Vite 的 `public/` 重名，公开资产的匿名重下载校验没有执行。发布本身已生效。

2026-12-07 修正：复核目录改为仓库中不存在的 `redownloaded`。本机抽取 publish 步骤脚本通过 `bash -n`；在含 `public/` 的沙箱里用 `file://` 地址执行下载校验段，旧写法复现 `File exists`，新写法通过，摘要不符和资产缺失分别以非零状态退出。本机校验工具为 `shasum -a 256`，CI 仍使用 GNU `sha256sum`。

同日用匿名地址复核公开资产：`SHA256SUMS` 摘要与草稿任务输出一致，`CastGlean-LICENSE.txt` 一致；其余资产因下载超时未完成。完整的发布后复核随下一个候选标签验证。

## 2026-12-12 RC 16 发布前审查与回归

比较基线为 `v0.1.0-rc.14`，包含审查开始时的 14 笔提交和未提交源码。[RC 15 构建](https://github.com/yexiyue/castglean/actions/runs/48924155452)在发现[后台刷新清空选声搜索词](../../../docs/knowledge/lessons/voice-picker-query.md)后主动取消，未生成公开版本。原标签保留。修复后用 `v0.1.0-rc.16`（`0c3a646a`）重新构建。升级前请阅读[助手历史清理和备份说明](../../../.github/release-notes/v0.1.0-rc.16.md)。

### Standards

审查提出的 7 项规范问题均已修复。恢复自动顺序现在显式清空手动优先级。成功导入后的快照读取失败只重试读取，避免重复导入。保存队列消息时保护草稿，只保存适用模型的优先级，传播偏好读取失败，在盲听事务内构造投票与评价回执，并恢复协议测试与实现同文件维护。另采纳 2 项简化建议，复用语音目录读取逻辑和运行状态枚举。

### Spec

审查提出的 6 项偏差均已修复。盲听保留期内可以回看、修改和撤销单样本评价，损坏的样本可以单独重试。混合文件排序只重排带编号文件，逐文件建书失败在对应文件下提示。窄窗口播报条目范围，只有一页时不再显示页长选择器。

### 验证边界

- 前端生产构建、格式与 lint 通过，单测 144 项通过。中英文目录各 2621 项，缺译为零。OpenSpec 严格检查 63 项通过。
- 两版间 Rust 源码相同。格式、全目标 Clippy、rustdoc 和绑定导出通过。Rust 库 576 项通过、15 项忽略，另有集成测试 2 项通过、2 项忽略。RC 16 首轮退出恢复测试曾在 `committed_transcript_and_tools_survive_process_exit_before_rig_answer` 的部分转录场景缺少续写内容。未改断言，单独复跑 10 次、全库复跑 3 轮均通过，原因尚未确认。
- RC 16 选声回归等待两次宿主状态读取，连续 5 次通过。Chromium 并发回归 338 项通过，切换减少动态效果时有 1 项未观察到中间帧。全套串行无重试 339 项通过。标签后另外调整测试，等待媒体查询引起的箭头节点替换完成再操作，单项连续 12 次通过。
- 本轮未用签名安装包验证真机升级、真实模型合成、原生 WebView 交互和 Windows CUDA。

### 公开发行结果

2026-12-12 13:33（上海），[RC 16](https://github.com/yexiyue/castglean/releases/tag/v0.1.0-rc.16) 公开为预发布。[首次运行](https://github.com/yexiyue/castglean/actions/runs/48928616984)的两个构建任务、草稿和发布任务均成功。发布任务匿名下载并比对更新清单和摘要表中的全部文件，验证了 RC 14 后修正的复核目录逻辑。

独立核对 10 项公开资产的 GitHub 摘要和 [SHA256SUMS](https://github.com/yexiyue/castglean/releases/download/v0.1.0-rc.16/SHA256SUMS)。更新清单提供两个带签名的下载地址。构建清单的两个目标均来自 CastGlean `0c3a646a41207c93a1bbdc57d4b7877bb21e5ce7` 和 TaleChime `08129613273685a3fe483a90ac1d6f59b9899a55`。macOS 使用 ad-hoc 签名，Windows 没有 Authenticode 签名。

| 安装包 | SHA-256 |
| --- | --- |
| `CastGlean_0.1.0-rc.16_aarch64.dmg` | `d8fb7fe586e1c7e752013b68a5e258b2bc2df9f9af4b292af75c8a75961c16a3` |
| `CastGlean_0.1.0-rc.16_x64-setup.exe` | `466af008f7d9c35f756938fc9bfe578e0f691be98e768e4b40bdea8b68c667a8` |

## v0.3.12

2027-01-02 用户单次授权直接发布稳定版，跳过三平台签名候选包人工验收，保留自动化、更新签名和安装检查。未验证项见[发行说明](../../../.github/release-notes/v0.3.12.md)与[开发验证](../integrate-gpu-inference-metrics/validation.md)。最终稳定包按发布结果另行核对。

## v0.3.13

2027-01-02 用户单次授权跳过三平台签名候选包人工验收，直接发布稳定版，保留自动化、安装包检查和正式更新签名。Windows 现场核对的是 v0.3.12 的 CUDA 程序和运行库。新版交互使用桌面模拟场景验证，覆盖下载、解压、取消、自检、失败重试和系统库复用。未验收项见[发行说明](../../../.github/release-notes/v0.3.13.md)。

## v0.3.14

2027-01-02 用户单次授权跳过三平台签名候选包人工验收，直接发布稳定版，保留自动化、安装包检查和正式更新签名。Windows 开发构建验证了独显判定、下载续传和缓存复用，未完成 Radeon 端到端合成。详见[开发验证](../integrate-gpu-inference-metrics/validation.md)与[发行说明](../../../.github/release-notes/v0.3.14.md)。

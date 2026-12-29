# 桌面发行操作

> 2026-12-27 策略更新：以下旧平台证书门槛及逐版证书例外均已废止，现行规则见[发行规格](specs/desktop-distribution/spec.md)。稳定版和候选版都使用 macOS 临时签名且不公证、Windows 未签名。正式更新签名及精确标签准入仍强制执行。v0.3.0、v0.3.1 分别获准直接发布并披露未完成的实机验收，后续实机验收规则不变。

当前工作流生成 Apple Silicon DMG、Windows x64 NSIS 安装器和 Linux x86_64 AppImage。Windows 和 Linux 开发版的推理进程依赖[系统 CUDA 及可选 cuDNN](../../../docs/knowledge/decisions/system-cuda.md)。正式版 v0.3.4 的 Windows 客户端仍按需下载运行库。实机验收另行记录。

## 标签打包与手动维护

日常推送和 PR 不跑桌面构建。[版本标签](../../../.github/workflows/desktop-release.yml)只构建一次前端和源码映射，三台原生 runner 并行各执行一次 Tauri 构建、打包和更新签名。宿主使用 ThinLTO、16 个代码生成单元和优化级别 3。Windows 和 Linux 各自下载两份 TaleChime GPU 归档。桌面仓库无需 CUDA 编译工具链。

[desktop-build.json](../../../.github/desktop-build.json) 的 `talechime` 固定宿主 SDK 源码，`gpu.commit` 独立固定已发布的引擎。仅改桌面业务代码不需要重建 GPU。升级引擎时先确认 [TaleChime GPU engine](https://github.com/yexiyue/talechime/actions/workflows/gpu-engine.yml) 已从 main 交付 `gpu-<完整提交>`，对齐 `gpu.protocol`、SDK 协议和 `gpu.arches`。试编译产生的 Actions 归档仅作验证，不能代替正式来源。首次引擎发行前请勿推桌面版本标签。

[下载脚本](../../../.github/scripts/gpu_components.py)按平台及架构并行取包，在解压前核验 GitHub 构建证明的仓库、工作流、来源提交和分支。解压只允许 component.json、licenses.zip 和普通 CUDA、cuDNN 两个指定程序。打包前检查 SDK 的协议与架构表，随安装包附上对应平台的许可证。摘要、平台、架构、协议或运行号不符时停止打包。构建清单 `gpuComponents` 保留每份程序的 SHA-256、NVCC、来源提交和运行号。架构 8.6 和 8.9 共用 sm_86，12.0 使用 sm_120。详见[交付边界](../../../docs/knowledge/decisions/parallel-gpu-builds.md)。

[Desktop maintenance](../../../.github/workflows/desktop-delivery-checks.yml) 不发布版本，也不访问发布密钥。

| 操作 | 用途 |
| --- | --- |
| `gh workflow run desktop-delivery-checks.yml --ref develop -f task=check` | 脚本回归，不依赖引擎发行状态 |
| `gh workflow run desktop-delivery-checks.yml --ref develop -f task=verify-gpu` | 引擎发行后核对四份归档及构建证明 |
| `gh workflow run desktop-delivery-checks.yml --ref develop -f task=inspect-packages -f tag="$TAG"` | 指定采用新架构的已发布版本，检查 Windows 安装和官方音色、Linux 解包及无 GPU 启动 |

## 配置签名

在 GitHub 的 `desktop-candidate-signing` 和 `desktop-stable-signing` 环境分别配置 Tauri 更新密钥，备份私钥并保留公钥供复验。关闭签名环境的 Required reviewers，保留标签准入规则。候选环境仅允许 `v*-rc.*` 标签。候选版使用 macOS ad-hoc 签名及未加 Authenticode 的 Windows NSIS，更新资产使用候选 Tauri 密钥。稳定版同样使用 macOS 临时签名且不公证，Windows 安装器、应用和 CUDA worker 未签名。发布时披露系统拦截风险。稳定环境仅允许已批准的精确版本标签，更新签名和版本验证不变。

| 类型 | 环境项 |
| --- | --- |
| Tauri 签名 secrets | `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |
| Tauri 变量 | `TALETWILL_UPDATE_PUBLIC_KEY` |

公钥值是 Tauri signer 生成的 `.pub` 文件内容。

## 发布前自检

发行时不合并 `tauri.mcp.conf.json`，也不启用 `mcp-development` 或 `--all-features`。分别检查默认宿主和 TaleChime 独立引擎的依赖树，确认未引入 `tauri-plugin-mcp-bridge`。从更新包和安装器检查主程序及 worker 的桥接命令与插件标记，启动实物后用系统控件复核常用操作。

可在仓库根执行 `python3 -B -m unittest discover -s .github/scripts`。安装 `minisign` 时还会用临时测试密钥验证签名原件可读、文件替换后拒绝。标签流程只对实际更新包验签。使用 `RELEASE_TAG=v0.3.1 python3 -B .github/scripts/desktop_release.py validate` 核对版本与本次平台策略。该命令只读取标签、包版本、锁文件与发布说明。

汇总任务核对应用和引擎提交、同一工作流运行、标签、目标三元组、完整文件集合和摘要，生成 GitHub 归档清单 `taletwill.json`，从磁盘复读验签后派生云端清单 `updater.json`。只有三个平台的公开下载地址都指向该标签的指定 HTTPS 文件、清单签名和旁边的签名文件一致、签名版本和实际文件相符时才生成总校验表。

## CrabNebula 分发

- 在 `yexiyue/taletwill` 的 GitHub Environment `desktop-crabnebula` 中保存组织读写 Secret `CN_API_KEY`，只允许 `v*` 标签。与两个更新签名环境分开。轮换时先用新密钥只读核对应用和渠道，再替换环境 Secret 并撤销旧密钥。禁止写进源码、构建产物或网站。
- [发布任务](../../../.github/workflows/desktop-release.yml)在同一个发布锁内下载官方 Linux CLI，固定资产 ID、SHA-256 和版本。更新 CLI 时一起核对三项，并复测 list、draft、show 的 JSON 和上传参数。
- [云发布脚本](../../../.github/scripts/cloud_release.py)直接使用本次汇总并已对照 GitHub 资产元数据的同一批文件。正式标签进入 `stable`，RC 进入 `candidate`。保留 `speedtest` 用于独立测速。所有渠道均显式命名，不依赖平台默认页。持有直链即可下载，不能把命名通道当作访问控制。DMG 只供安装，macOS 归档只供更新。NSIS 和 AppImage 各上传一次，兼作安装与更新。平台签名随更新资产登记，另上传 `updater.json`。
- 草稿完成后先公开并校验 GitHub，再按原草稿 ID 发布云端。GitHub 核对文件集合、大小、上传状态和 SHA-256，云端核对发布状态、资产 ID、平台、文件大小和更新签名。Actions 摘要列出固定地址。官网仅解析同版 stable 安装包的重定向。发布状态不能证明 CDN 下载完整，网络或资产异常时另行下载对照 SHA256SUMS。
- 失败时重跑原运行的失败任务。若 GitHub 已公开但云端未完成，先核对版本、渠道、SHA256SUMS 摘要和草稿资产。相同草稿可补齐缺失文件，已发布版本只复验。遇到同名冲突、重复版本或渠道已前进时停止，不覆盖资产或降低版本。若已发布的字节错误，暂停推广，核对两端实际状态并用更高版本修复。首个新 RC 需与下一个 RC 做签名升级、缓存恢复和安装重启实测。

## 推送标签并自动发布

1. 将 Tauri、Cargo、前端版本及 Cargo.lock 对齐，检查 TaleChime pin，提交 `.github/release-notes/<tag>.md`。除逐版获得授权并披露未测项的情形外，稳定发版前用候选包实机验收，填写已验证的系统、NVIDIA 显卡和驱动，移除 `pending-platform-verification` 标记。
2. 在包含新工作流的提交上创建版本标签。候选标签来自 `develop`，自动读取 candidate 通道的最新候选清单，无需预先指定下一个标签。稳定标签来自 `main`。推送时只指定本次标签，例如 `git push origin refs/tags/v0.1.0-rc.13`。
3. CI 按本版本平台策略构建安装包，独立签署和校验三个平台的更新包，将完整资产上传到草稿，按上传结果复核摘要。通过后自动公开。候选版标记为 Pre-release，稳定版通过版本顺序检查后成为 Latest。发布后的 PostHog 标注失败可单独重试。
4. 记录真实安装和升级结果。候选 A → B 使用同一候选应用标识和公钥，核对升级后的版本、工程、已采用音频、停顿和设置。对公开稳定包按实际摘要复验干净安装和首章制作，稳定源 A → B 随下一稳定版复验。

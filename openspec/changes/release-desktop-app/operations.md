# 桌面发行操作

当前工作流生成 Apple Silicon DMG 和一个 Windows x64 NSIS 安装器。Windows 包含 CPU 宿主和独立 CUDA worker，CUDA 运行库由应用按需准备。

## Windows 原生构建

Windows native builds 在独立 job 分别链接 CPU 宿主与 CUDA worker。Release 构建将 worker 打进同一个 NSIS 安装器。CUDA 构建使用 `.github/desktop-build.json` 中的 Toolkit 与 compute capability，首轮 `120` 用于验证 RTX 50 系列构建配置。支持的 GPU 与驱动范围以下载包实测为准。

## 配置签名

在 GitHub 的 `desktop-candidate-signing` 和 `desktop-stable-signing` 环境分别配置 Tauri 更新密钥，备份私钥并保留公钥供复验。关闭签名环境的 Required reviewers，保留标签准入规则。候选环境仅允许 `v*-rc.*` 标签。候选版使用 macOS ad-hoc 签名及未加 Authenticode 的 Windows NSIS，更新资产使用候选 Tauri 密钥。仅 `v0.1.0`、`v0.2.0` 和 `v0.2.1` 对 macOS 应用做 ad-hoc 签名且不公证，Windows 主程序、安装器和 CUDA worker 未签名。稳定环境按精确标签逐一准入。后续稳定版须先补齐下表中的平台证书与公证凭据，完成签名候选验收并为新标签单独准入。禁止给分支、候选或通配标签开放稳定环境。

| 类型 | 环境项 |
| --- | --- |
| Tauri 签名 secrets | `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |
| Tauri 变量 | `CASTGLEAN_UPDATE_PUBLIC_KEY` |
| Apple secrets | `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_PASSWORD` |
| Apple 变量 | `APPLE_SIGNING_IDENTITY`、`APPLE_TEAM_ID` |
| Windows secrets | `WINDOWS_CERTIFICATE`（base64 PFX）、`WINDOWS_CERTIFICATE_PASSWORD` |

Windows 签名需要能在 runner 上由 SignTool 使用的受信任签名身份。如果采用远端签名服务，调整 Windows 的签名步骤及凭据来源，通过同样的签名验证。公钥值是 Tauri signer 生成的 `.pub` 文件内容。

## 发布前自检

发行时不合并 `tauri.mcp.conf.json`，也不启用 `mcp-development` 或 `--all-features`。分别检查默认宿主和 Windows 的 `cuda-worker` 依赖树，确认未引入 `tauri-plugin-mcp-bridge`。从更新包和安装器检查主程序及 worker 的桥接命令与插件标记，启动实物后用系统控件复核常用操作。

先在仓库根执行 `python3 -B -m unittest discover -s .github/scripts`。安装 `minisign` 时还会用临时测试密钥验证签名原件可读、文件替换后拒绝。CI 的草稿任务安装校验工具后会单独复跑该项。使用 `RELEASE_TAG=v0.2.1 python3 -B .github/scripts/desktop_release.py certificates` 核对版本与本次平台策略。该命令只读取标签、包版本、锁文件与发布说明。

汇总任务核对应用和引擎提交、同一工作流运行、标签、目标三元组、完整文件集合和摘要，生成更新清单后从磁盘复读。只有两项平台的公开下载地址都指向该标签的指定 HTTPS 文件、清单签名和旁边的签名文件一致、签名版本和实际文件相符时才生成总校验表。

## 推送标签并自动发布

1. 将 Tauri、Cargo、前端版本及 Cargo.lock 对齐，检查 TaleChime pin，提交 `.github/release-notes/<tag>.md`。除上述三个版本明确披露未测项外，稳定发版前用候选包实机验收，填写已验证的系统、NVIDIA 显卡和驱动，移除 `pending-platform-verification` 标记。
2. 在包含新工作流的提交上创建版本标签。候选标签来自 `develop`，其更新源由该提交的 `.github/desktop-build.json` 中 `candidate_feed_tag` 决定。稳定标签来自 `main`。推送时只指定本次标签，例如 `git push origin refs/tags/v0.1.0-rc.13`。
3. CI 按本版本平台策略构建安装包，独立签署和校验两个平台的更新包，将完整资产上传到草稿，再下载复验摘要和构建身份。通过后自动公开。候选版标记为 Pre-release，稳定版通过版本顺序检查后成为 Latest。CI 在发布后使用匿名下载确认更新源和资产字节。
4. 记录真实安装和升级结果。候选 A → B 使用同一候选应用标识和公钥，核对升级后的版本、工程、已采用音频、停顿和设置。对公开稳定包按实际摘要复验干净安装和首章制作，稳定源 A → B 随下一稳定版复验。

重试失败的 job 时复用原运行。已有资产逐字节核对，同名异内容时停止。如果发布已成功而匿名校验失败，可重试发布 job 复验原有资产。公开资产有故障时按设计处理 Latest 指针和更高版本修复。

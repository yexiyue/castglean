# CrabNebula 分发与恢复

2026-12-29 · Tauri 2，官方 cn 0.13.6，macOS Apple Silicon、Windows x64、Linux x86_64。适用于采用[新工作流](../../../.github/workflows/desktop-release.yml)的标签。

## 决定

- 用 GitHub 保留签名原件、校验表、完整发行说明和构建身份。复用已验收的文件，显式指定[安装平台和更新平台](https://docs.crabnebula.dev/cloud/cli/upload-assets/)。避免默认扫描把 DMG 当作更新包，或重复上传 NSIS 与 AppImage。
- 新客户端从对应云渠道的 `updater.json` 读取 [Tauri 静态清单](https://v2.tauri.app/plugin/updater/)，保留双语亮点、平台提示、字节数与原签名。更新 URL 同时绑定版本、平台文件名和渠道。若等待期间渠道前进，旧文件名可能返回 404，应重新检查。按需另复核[云端原生更新接口](https://docs.crabnebula.dev/cloud/cli/fetch-latest-release/)与清单指向同一内容。
- [官网](../../../website/scripts/release.mjs)在构建时使用稳定版文件名解析云端固定资产 ID，从 GitHub 读取长度并检查摘要格式，不跟随重定向下载整包。这样旧页面不会在新版本发布时指向不对应的安装包。云端可能[清理长期无人下载的旧版](https://docs.crabnebula.dev/cloud/org-management/billing/)，历史归档仍保留在 GitHub。
- 两个平台无法同时切换。按照[发行操作](../../../openspec/changes/release-desktop-app/operations.md#crabnebula-分发)恢复，先确认原始运行和摘要，不重建同版本覆盖发布。草稿可核对资产 ID、文件名、平台、长度和签名，完整 CDN 字节可在发布后按需验证。组织级永久写密钥仅由发布环境提供给准备和发布两个步骤。

## 证据与待验项

2026-12-29，[v0.3.4](https://github.com/yexiyue/taletwill/releases/tag/v0.3.4) 已在 stable 分发。后续标签改用同批本地文件、GitHub 资产摘要和云端发布回执，省去整包回读。新版官网脚本已实测能解析该版三个固定下载地址，未据此推断 CDN 文件内容或新流程的正式发布结果。

v0.3.3 的 speedtest 只上传三个安装包。广东电信单线路试验曾发生中断，Windows 重试成功，Linux 续传成功。三包均与 GitHub 原件一致，不能据此承诺全国可用性或客户端自动续传。通过官网解析器的独立测试再次核实三份真实资产的固定链接和摘要。

使用 v0.3.3 原始构建清单、安装包、更新包及签名在本地复跑汇总，三份更新签名及签名版本通过，GitHub 清单逐字节一致。新派生的云清单未上传。

新密钥已只读核对应用和通道，GitHub 环境限制为版本标签。已核对 Linux x86_64 CLI 的固定下载与 SHA-256。尚待首次真实 RC 流水线验收带签名云草稿、发布和原生更新响应，随后验证 RC 跨版安装与重启。测速通道不参与这两项验收。

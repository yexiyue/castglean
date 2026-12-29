## Why

国内直连 GitHub 下载耗时波动明显，CrabNebula 实测可分发三平台安装包。将同一次构建的签名产物接入云端，避免手动复制遗漏平台或混用测速渠道。

## What Changes

- **BREAKING** 新构建只从 CrabNebula 的 stable 或 candidate 查更新，取消预填下一候选标签。保留应用身份、签名版本检查与本地数据。
- 用受限 GitHub 环境在串行发布阶段管理云草稿、验收 CDN，保留 GitHub 发行归档和安装验收。
- 官网构建从同版本稳定通道解析固定下载链接，校验来源与大小，隔离测试版本。

## Capabilities

### New Capabilities

- `cloud-desktop-delivery`：跨平台分发、渠道与失败恢复。

### Modified Capabilities

无。补充仍在实施中的 desktop-distribution 和 desktop-updates 的发行约束。

## Impact

涉及 GitHub Actions、发行脚本、Rust 更新来源检查、官网构建和发布文档。云写权限仅用于发布。

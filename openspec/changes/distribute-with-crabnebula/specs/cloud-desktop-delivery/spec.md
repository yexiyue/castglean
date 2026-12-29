# Spec Delta

## Purpose

让织声桌面用户通过独立的云分发通道取得已验证的三平台安装包和更新，保证候选、正式与手工测速相互隔离，发生部分发布时可安全复验。

## ADDED Requirements

### Requirement: 从已验证产物发布
流水线 MUST 仅使用同次签名验收的文件，区分 stable 与 candidate，不能让 speedtest 成为发布目标。

#### Scenario: 正常发布
- **WHEN** 标签、来源、版本与签名均通过
- **THEN** 上传 DMG、macOS 更新归档、NSIS 和 AppImage，保留更新签名并在发布后检查匿名下载字节及清单

#### Scenario: 重跑或冲突
- **WHEN** 目标已有草稿或已发布
- **THEN** 仅同版本同渠道同构建可继续，拒绝覆盖、回退和资产冲突，已发布时只能复验

### Requirement: 保持客户端信任边界
发行包 MUST 只接受指定应用、渠道、版本和目标文件，保留签名版本检查、展示元数据和缓存复验。

#### Scenario: 不匹配的下载
- **WHEN** 地址指向其他渠道或文件
- **THEN** 在下载前拒绝

### Requirement: 官网只引用稳定资产
官网 MUST 绑定已核实的同版稳定资产，不能向访客泄露凭据。

#### Scenario: 切换或缺失
- **WHEN** 稳定版未就绪、文件不全或校验异常
- **THEN** 禁止混搭不同来源版本或使用候选与测速链接

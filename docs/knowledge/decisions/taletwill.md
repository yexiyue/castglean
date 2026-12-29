# 织声更名与本地数据

2026-12-27，适用于 0.3.1 起的桌面分发。0.3.0 曾为 CastGlean 0.2.0 的精确地址检查提供旧文件名副本和第二份清单。维护者决定结束这条更新通道。已公开的历史资产保持原样。

[发版脚本](../../../.github/scripts/desktop_release.py)在 0.3.1 至 0.3.3 只生成 `taletwill.json` 和 TaleTwill 安装包。后续云端清单见[CrabNebula 分发](crabnebula-delivery.md)。[客户端](../../../src-tauri/src/desktop_updates/offer.rs)继续核对版本、平台和下载地址。织声 0.3.0 读取的本地化说明字段仍叫 `castglean`。旧 CastGlean 用户需手动安装并保留本机数据目录。

| 保留项 | 用途 |
| --- | --- |
| `com.yexiyue.castglean` 和独立的 `.rc` 标识 | 定位原来的配置、工程、缓存与更新渠道 |
| `castglean.sqlite3`、`app-state.json`、`app.castglean.llm` | 读取工程、偏好和系统凭据，保留分析开关和匿名安装身份 |
| 官方音色仓库地址和固定的模型文件路径 | 保持既有安装和固定提交可读。1.0.1 版许可改用 TaleTwill 署名 |
| 支持会话的存储键、维护端私有配置目录和反馈草稿标识 | 保留既有支持会话、凭据和防重复提交记录 |

## 官方音色署名

2026-12-27，发行人授权首批 22 声改用 TaleTwill 署名，其他条件保留。音色包内部描述也含署名，只替换界面文案会造成许可不一致。重发后包摘要变化，不能仅凭旧目录的安装记录授予来源。客户端对受信旧包和本机参考进行双重核对，保留用户备注与绑定。见[1.0.1 固定快照与复验](../../../openspec/changes/add-official-voice-packs/edition-1.0.1.md)。

## 发布与诊断

Rust 主程序、CUDA 进程、发布环境变量和日志段已采用 `taletwill` 或 `TALETWILL_`。日志按编号排列，最后展示最近一次异常，不让文件名前缀决定展示顺序。旧日志不加入新诊断包。每次升级的实机验收与检查边界见[发行记录](../../../openspec/changes/release-desktop-app/validation.md)。

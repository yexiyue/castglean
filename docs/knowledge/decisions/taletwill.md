# 织声更名与更新兼容

2026-12-27，macOS 与 Windows。已发布的 CastGlean 0.2.0 对更新 URL 做完整字符串校验。仅依赖 GitHub 仓库重命名的重定向无法通过文件名校验。

[发版脚本](../../../.github/scripts/desktop_release.py)将已校验的更新包以旧名增加副本，供旧仓库路径下的 latest.json 使用。保留 GitHub 旧路径的重定向，避免重用旧仓库名。新版使用 taletwill.json 和新仓库的 TaleTwill 文件名。[客户端](../../../src-tauri/src/desktop_updates/offer.rs)仍严格校验 URL。

保留应用标识、候选标识、内部二进制名、更新密钥、历史数据字段和官方音色署名。更名没有迁移用户目录。脚本测试覆盖两个入口的文件内容、签名和地址，旧路径可读现有公开清单。正式发布前仍需实测双平台覆盖升级、安装目录与快捷方式，特别是 Windows 产品名变化后的卸载项。

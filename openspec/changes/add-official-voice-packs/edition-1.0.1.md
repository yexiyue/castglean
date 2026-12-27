# TaleTwill 中文音色 1.0.1

2026-12-27，发行人授权将[首批 22 声](first-edition.md#入选范围)的署名更新为 **TaleTwill**。仅限非商业用途，使用时须标明 AI 合成。[完整许可](https://huggingface.co/datasets/yexiyue/castglean-voices/blob/a0005566eba44b1deed1b323521903eb746f6ef7/LICENSE)的其余条件不变。[1.0.0 原文](https://huggingface.co/datasets/yexiyue/castglean-voices/blob/8f1aa0d0538c0d1eacaec98f7e10650aa83f5c2d/LICENSE)仍可按旧版本查看。

## 本次发行

- [固定快照](https://huggingface.co/datasets/yexiyue/castglean-voices/tree/a0005566eba44b1deed1b323521903eb746f6ef7)包含 71 份文件。[发行合并请求](https://huggingface.co/datasets/yexiyue/castglean-voices/discussions/1)一次合入全部 48 项变更。根许可、说明、逐声许可、目录与音色包内的署名一致。
- 目录 SHA-256 为 `c00a91b7b92e0f881b0650e968db224ff1331689ff314fcdfa9278b9a44621e2`。使用[匿名复验工具](../../../tools/official-voices/mirror.py)按固定提交回读并同原始发行目录逐文件比对，通过后才替换[桌面内置目录](../../../src-tauri/src/voices/official/catalog.json)。
- 制作使用临时 TaleChime v3 库导入、更新描述并导出。解包比对确认只有描述中的署名和资产摘要改变。资产 ID、指纹、参考 WAV、逐字稿、创建时间、试听和[实测记录](https://huggingface.co/datasets/yexiyue/castglean-voices/blob/a0005566eba44b1deed1b323521903eb746f6ef7/quality.json)保持不变。模型范围与未验证项沿用[首版记录](first-edition.md)。

## 已有安装

[对照表](../../../src-tauri/src/voices/official/previous.json)以官方 ID 为键。`current` 对应新目录的包 SHA-256，`sha256`、`bytes` 和 `digest` 分别来自 1.0.0 条目的包 SHA-256、字节数和资产摘要。它只用于核对留在数据目录内的原包，不参与下载或新导入。宿主还会检查 SDK 导入关系、本机指纹、录音与转写，再为新版生成安装记录。原版缓存丢失或损坏时保留本机数据，用户可从当前目录重新下载。已有工程、录音和个人备注均不自动改写。

## 验证范围

- 离线制作与镜像工具 13 项测试通过。以公开的 1.0.0 和 1.0.1 快照分别在隔离库安装 22 声，测试更换目录、错误包、个人备注、按原 ID 重开、重新选角和退回前一版。
- 桌面下载模块从固定提交逐个获取 22 份音色包及 22 份试听，再把远端指向无效版本，44 份文件全部从本机缓存复验通过。
- 浏览器中的桌面模拟接口完成 9 项音色交互测试，官网的中英文许可页核对当前署名、版本与不可变的许可链接。没有写入用户音色库或重新合成参考。

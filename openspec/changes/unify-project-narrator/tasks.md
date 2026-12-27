## 1. 实施

- [x] 1.1 统一宿主、批次和重录旁白解析，移除书籍音色覆盖
- [x] 1.2 共享配音编辑器并展示录音与新生成的区别
- [x] 1.3 同步文档、自动化和浏览器检查
- [x] 1.4 真实设备克隆生成、重启及批量验收

- [x] 1.5 中途换模换声、重试和新批次桌面验收

## 验证边界

- Rust 1.99.0 MSVC，TaleChime c9c5f21。格式、Clippy（含测试，拒绝警告）、rustdoc、Specta 导出通过。库测试使用[测试清单和短临时路径](../../../docs/knowledge/lessons/local-storage-windows-validation.md#2026-12-27-windows-单元测试程序)复验，814 项通过、31 项忽略。
- [音色选择与试听](../../../tests/unit/voice-audition.test.mjs)检查音色、模型、设备和兼容条件，覆盖推荐顺序、已选模型缺失和混合设备列表。[章节重做](../../../e2e/chapters/chapter-audio-redo.spec.mjs)保留旧预置录音，换绑后重做用克隆组合。浏览器宿主与音频为夹具。
- [Windows 桌面实测](../../../docs/desktop-studio/chapter-audio-validation.md#2026-12-27-windows-工程旁白验收)覆盖明仪和 IndexTTS 2.5、Kokoro 旧版保留、单章生成、两个新章节批量生成、重启回读及参考缺失与还原。[中途换模与换声](../../../docs/desktop-studio/chapter-audio-validation.md#批量生成中途换模与换声)覆盖两种模型、两份官方参考、重试和新批次。所选段落的克隆试听、缺少模型的原生修复入口未在这次设备验收中覆盖。
- 前端类型、构建与 lint 通过，Vitest 276 通过、2 跳过。Edge 在桌面夹具上回归 60 项通过。调整当前录音的位置后，另跑 12 项通过（有重叠），含缺少模型、草稿试听、应用和跨模式同步、明暗主题及中英文小窗口。构建仍有大分块提示。
- 批次修复后 Edge 相关回归 36 项通过，包含收听错误与换声提示。Vitest 并发链接期间一项超时，限制两个 worker 全量重跑通过。

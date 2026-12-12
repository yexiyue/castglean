# 音色选择器刷新后搜索词丢失

2026-12-12，macOS 上的 Chromium 桌面夹具，Base UI 1.9.0。

在章节检查器打开音色选择器，输入音色 ID 后先不选择。章节音频状态定期刷新，搜索词可能被清空。150 个音色的夹具里，原本唯一匹配的 `voice-149` 变回 150 条结果。立即点击首项会误选其他音色。

Base UI 的 `ComboboxInput` 重新关联弹层内的输入元素时，如果根组件没有声明输入值或初始值，就会将查询清空。[音色选择器](../../../src/components/projects/character-voice-picker.tsx)显式设置 `defaultInputValue=""`，保持查询与已选音色独立，关闭时仍由组件清理过滤条件。

修复后独立页面连续观察 9 秒，查询与唯一匹配项保持不变。[章节选声回归](../../../e2e/chapters/chapter-voice-picker.spec.mjs)等待后续两次音频状态读取，再检查搜索词、匹配数和最终试听的 ID。原生 WebView 与输入法组合输入仍需实测。

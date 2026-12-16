# 跨行旁白试听错段

2026-12-15，CastGlean 0.1.0-rc.16，macOS 原生 WebView。参见[段落试听验收](../../../openspec/changes/anchor-voice-auditions-to-paragraphs/validation.md)。

## 宿主统一取文（2026-12-16）

定位摘录最多返回 8192 字节。若空白已占满这个窗口，前端再提取首段会误报无可用原文。[工作台试听](../../../src/components/projects/chapter-voice-auditions.tsx)改用 `chapter_analysis_audition_text`，与选角共享 [FrozenExcerpt](../../../src-tauri/src/chapter_analysis/evidence.rs) 的范围校验和首段截取。宿主测试覆盖前置 9000 个空格、CRLF、空范围和第 500 个字符是多字节字符的情况。定位摘录保持原上限。

## 复现与原因

分析可以把连续的旁白合并。打开一个这样的章节，在同一条归属中点第二个自然段，点击「生成试听」。旧界面以归属 ID 标记选中位置，30 行同时亮起，试听从章标题开始取满 500 字。即使把卡片高度调大，合成所用的仍是整条归属的开头。

另有两个容易漏掉的情况。窄栏中卡片可能生成在可视区下方，播放行出现后还会再次增高。选角建议里有试听计划记录，也可能尚未批准或生成失败，不能据此认定已有音频。

## 处理

- [正文行](../../../src/components/projects/workspace-source-line.tsx)保留用户所点自然段的 UTF-8 字节范围。编辑说话人和正式录音仍使用各自的范围。程序定位到局部原文时保留精确坐标。
- [章节试听](../../../src/components/projects/chapter-voice-auditions.tsx)按工程、章节、目标和范围隔离。读取结束后核对本次请求身份，离开再回到同一段也要丢弃上一次迟到的结果。
- 新卡出现及高度变化时就近显示操作区，用户滚开后停止跟随。切回旧段或恢复记录时不滚动。验收时分别检查生成中、完成、长文展开，用控件中心点命中测试确认没有被底栏遮住。
- [选角计划](../../../src-tauri/src/voice_binding/suggest/auditions.rs)从受理时的坐标读取试听文字。只有已完成且可读的录音可以直接播放。用户修改过的已批准文本随录音保留，不根据今天的选择重建历史文案。
- [助手审批卡](../../../src/components/assistant-ui/tools/casting-approval.tsx)对共用的原文只展示一次，编辑按候选隔离。2026-12-15 的[助手试听重构](assistant-auditions.md)将方案移入输入区。复测时检查长列表独立滚动、生成按钮可见、收起与返回后草稿不丢失。即使当前不能审批，也应能读完方案。

## 验证边界

[浏览器回归](../../../e2e/chapters/paragraph-audition.spec.mjs)使用公开合成样例。另以隔离副本在真实桌面验证 VoxCPM 的短段和长段。真实模型的其他声线、旧会话的历史音频与不同平台的听感需要分别验证。

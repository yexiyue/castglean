# Tasks

## 1. Rust 宿主：暂存音频分析与两级描述生成

- [x] 1.1 在 `src-tauri/src/voices/analysis.rs` 抽取单条 WAV 的本地分析函数 `analyze_wav`，支持零模型纯声学与已下载分类模型增量叠加
- [x] 1.2 新增 `src-tauri/src/voices/studio/description.rs`，实现确定性模板格式化（对齐选角关键词与中英文）及受控 LLM 润色 + 超时/失败回退，并补充单元测试
- [x] 1.3 在 `src-tauri/src/voices/studio/commands.rs`、`types.rs` 与 `lib.rs` 新增并注册 `analyze_voice_reference_audio` 与 `describe_voice_reference_audio` 命令，重新导出 `src/lib/bindings.ts`

## 2. 前端：「参考录音」表单辅助生成与交互

- [x] 2.1 在 `src/components/voices/reference-recording-form.tsx` 与 `voice-studio-page.tsx` 接入暂存音频分析、听感估计行、空草稿自动生成、显式生成按钮、快捷特征标签及回退提示
- [x] 2.2 更新中英文文案（`src/locales/zh/messages.po`、`src/locales/en/messages.po`）与测试夹具（`tests/helpers/desktop-fixture.tsx`）

## 3. 验证与收尾

- [x] 3.1 运行 Rust 单元测试、Clippy、TypeScript 类型检查、前端 lint 与单元测试，确认所有门禁通过
- [x] 3.2 更新 OpenSpec 任务状态与知识库/文档引用（如需要）

# Tasks

## 1. TaleChime 与宿主 ASR 接入

- [x] 1.1 在 TaleChime 确认或导出 `qwen3-asr` 接口及模型清单，并在 `src-tauri/Cargo.toml` 完成依赖接线，运行 `cargo check --manifest-path src-tauri/Cargo.toml` 验证编译通过
- [x] 1.2 在模型中心「分析模型」清单中注册本地 ASR 模型条目（缓存盘点、下载计划、取消/重试与加载校验），并补充宿主单元测试验证盘点状态

## 2. 参考音频转写命令

- [x] 2.1 在专用引擎线程与 `voices::studio` 中实现参考音频 ASR 转写命令（消费已解码 WAV 并返回识别文本），重新生成 `bindings.ts` 并通过 `cargo test` 验证命令与错误边界

## 3. 前端「参考录音」交互与文案

- [x] 3.1 调整 `src/components/voices/voice-studio-page.tsx` 的参考录音流程：支持先选音频、ASR 就绪且转写为空时自动识别填入、已有手写文本时不覆盖并提供「自动识别」按钮，以及未就绪时的轻量引导
- [x] 3.2 更新 `src/locales/zh/messages.po` 与 `src/locales/en/messages.po` 的新增文案，运行 `pnpm build` 与相关前端测试验证无报错

## 4. 轻量转写与双模型管理

- [x] 4.1 对照角色、项目及公开真人样本，记录处理条件、资源开销与[识别质量边界](../../../docs/knowledge/decisions/reference-transcription.md)
- [x] 4.2 实现独立资源、偏好持久化与会话切换，验证缺失、损坏和回退
- [x] 4.3 首次设置、模型中心、朗读设置、导入和听声克隆共用同一转写能力，完成中英界面与交互验证

2026-12-30，macOS M4 Pro。宿主定向测试 18 项通过。使用两份真实权重与项目样本，在同一个宿主会话依次切换 SenseVoice、Qwen、SenseVoice，三次均从指定模型得到非空转写。可通过 `TALETWILL_TEST_ASR_HUB` 与 `TALETWILL_TEST_ASR_WAV` 指定本地路径，在 src-tauri 运行 `cargo test --lib cached_reference_session_switches_recognizers -- --ignored` 复验。

前端 475 项单测通过。最终绑定生成后复验 20 项 Playwright 交互，覆盖首次准备、模型中心、偏好切换、草稿保护和小窗交接。浏览器使用模拟 IPC，真实模型使用 SDK 及宿主测试入口。未验收跨平台下载、系统回环录制和新模型的克隆听感。

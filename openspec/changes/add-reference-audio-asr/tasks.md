# Tasks

## 1. TaleChime 与宿主 ASR 接入

- [x] 1.1 在 TaleChime 确认或导出 `qwen3-asr` 接口及模型清单，并在 `src-tauri/Cargo.toml` 完成依赖接线，运行 `cargo check --manifest-path src-tauri/Cargo.toml` 验证编译通过
- [x] 1.2 在模型中心「分析模型」清单中注册本地 ASR 模型条目（缓存盘点、下载计划、取消/重试与加载校验），并补充宿主单元测试验证盘点状态

## 2. 参考音频转写命令

- [x] 2.1 在专用引擎线程与 `voices::studio` 中实现参考音频 ASR 转写命令（消费已解码 WAV 并返回识别文本），重新生成 `bindings.ts` 并通过 `cargo test` 验证命令与错误边界

## 3. 前端「参考录音」交互与文案

- [x] 3.1 调整 `src/components/voices/voice-studio-page.tsx` 的参考录音流程：支持先选音频、ASR 就绪且转写为空时自动识别填入、已有手写文本时不覆盖并提供「自动识别」按钮，以及未就绪时的轻量引导
- [x] 3.2 更新 `src/locales/zh/messages.po` 与 `src/locales/en/messages.po` 的新增文案，运行 `pnpm build` 与相关前端测试验证无报错

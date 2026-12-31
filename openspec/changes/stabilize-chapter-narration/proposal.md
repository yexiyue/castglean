## Why

长文本出现 Nano 跳读，过多短句独立生成也会造成韵律和音色重置，需要让原有标点决定边界，按模型管理声音和回读。
## What Changes

- 中文长句推荐离线 WeTTS，可选择仅用规则，无有效预测时自动回退。
- 书籍试听复用段落断句和语气策略，试听与章节生成展示真实阶段和可展开的实际用量。
- 保护已选音色的参考身份，减少连续章节单元的声音波动。
## Capabilities
### New Capabilities
### Modified Capabilities
- chapter-audio: 合成边界与声音一致性
## Impact

Rust 宿主、共享模型缓存、TaleChime，沿用原始字节范围和既有录音版本。

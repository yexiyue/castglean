## Why

同章混用预置音色时，章节执行器只持有一个已加载模型。旁白与角色交替会重复初始化已有本地权重的模型，拉长整章制作时间。

## What Changes

- 在当次章节任务的引擎线程中保留有限个 CPU 模型实例，按冻结配置复用。
- 可用内存不足或无法读取时回退到单模型加载；保持顺序合成、已完成单元沿用和断点续跑。
- 对照测量 Kokoro＋MOSS 和 Kokoro＋VoxCPM 的加载次数、首段可播时间、整章耗时和峰值内存。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `chapter-audio`：章内 CPU 模型驻留和低内存回退。

## Impact

宿主章节执行器、内存检测和真实模型验收。缓存作用域为当次任务执行，Metal 和 CUDA 的加载策略沿用现有实现。

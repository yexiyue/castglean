# Proposal

## Why

共享缓存下载的 Xet 文件重建可能落后于网络接收。桌面端把五秒无逻辑增长显示成暂停般的「等待数据」，并用一次 Hub HEAD 判断所有来源，容易误导用户。

## What Changes

- 接入 TaleChime `support-pinned-http-transfers`，在原有自定义入口兼容固定路径的普通 HTTP(S) 文件。将 hf-mirror.net 加入推荐和限流回退，维持匿名访问与统一保存。同一官方 CDN 的 Alpha 和 Beta 只列一个。
- 区分入口响应、样本文件读取及实际模型就绪。普通文件探测有界，缺少样本时不推断所有模型缺失。
- 按阶段、文件和尝试聚合进度。区分用户暂停与估计过期，校验和发布期间保留任务反馈。
- 限流回退前校验文件集合与原确认范围，不扩展自动换源条件。
- 不新增平台目录、付费或自建分发、后台轮换与协议开关。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `native-model-preparation`：固定文件兼容、阶段进度、暂停恢复及限流回退范围。
- `first-run-onboarding`：向导与设置共用的来源探测、显示和选择。

## Impact

依赖 TaleChime 的 Rust 观察接口、兼容策略和受限计划。影响宿主 setup、engine、IPC 绑定、共享进度组件、向导、存储管理及中英文测试。沿用 engine.json v1 和已有缓存。详见[知识库规划](../../../docs/knowledge/plans/model-download-architecture.md)。

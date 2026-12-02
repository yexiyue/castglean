# Rig 子任务协作

## Purpose

让工程助手将相互独立的任务交给具有独立对话的子 agent。用户可观察并介入任务，各章的模型分析仍经过宿主的来源校验、归属验证与事务提交。

## ADDED Requirements

### Requirement: 原生子任务通信与工具权限

工程助手 SHALL 使用 Rig 的 `task`、`message` 和 `wait` 进行派发、补充和收集。子 agent SHALL 可继承父 agent 的工具并进一步缩小工具集合，也可在同一根运行的总上限内再委派。模型与推理配置 SHALL 来自已配置的连接和有效档位。

#### Scenario: 继续同一个子任务
- **WHEN** 父 agent 通过 `message` 给已有子 agent 追加要求
- **THEN** 目标子 agent 使用自己的既有对话继续，并将报告发回提问者

#### Scenario: 同级合作
- **WHEN** 同一父 agent 创建两个启用 `peers` 的任务
- **THEN** 两个子 agent 可互相发送和等待，Rig 拒绝循环等待

#### Scenario: 有界并行
- **WHEN** 主 agent 与子 agent 同时提交多个任务或模型请求
- **THEN** 一轮最多创建 8 个子任务，同时执行至多 4 个模型请求

### Requirement: 桌面子任务操作

桌面助手 SHALL 通过已持久化并投影的子任务身份定位用户操作。用户 SHALL 可在运行中补充指令，以及单独向子任务发送内容或停止其工作。

#### Scenario: 单独取消子任务
- **WHEN** 用户停止一个正在工作的子 agent
- **THEN** Rig 停止该 agent 及其后代，并同步其状态，其他子任务可继续

#### Scenario: 运行中追加说明
- **WHEN** 用户给正在运行的父或子 agent 补充说明
- **THEN** 消息进入目标 agent 的上下文并显示对应归属

### Requirement: 并行章节归属

工程助手 SHALL 能把多个独立章节分派给不同子 agent。宿主 SHALL 分别冻结章节来源和模型配置，保持目标隔离，并将每章实际结果回传到发起的任务。

#### Scenario: 并行分析两个章节
- **WHEN** 两个子 agent 被分别派发到两个不同章节
- **THEN** 每章有自己的受理、归属结果和回执，并可同时进行模型分析

#### Scenario: 重复和失败的章节
- **WHEN** 同一运行重复提交同一冻结章节或其中一章失败
- **THEN** 宿主去重或明确拒绝重复受理，其他章仍可结算并保留已提交的结果

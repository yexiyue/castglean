# 07 · 一个 agent 怎样请另一个帮忙

假设读者要“两章各出一份导读”。如果工作只是固定地对两个章号调用同一个函数，Rust 自己就可以调度两个任务。**什么时候值得用两个子 agent？** 当每章要独立决定查什么、怎样复核，还可能需要单独追问或停止时，让每章持有自己的对话和生命周期就有价值了。

你可以把子 agent 想成两位用同一套工具上班的编辑。两人能翻同一本书，但第一位在自己的草稿里记了什么，第二位不会自动知道。父 agent 要交代清楚目标、资料入口和交付物，最后收回各自的报告。

有个实用的判断题：如果同一位编辑已经决定要查两章，只是嫌逐章等待太慢，你需要第二位编辑吗？经典运行时的 `AgentRunner::tool_concurrency(n)` 可以设置同一回复中多个工具调用的并发上限，按配置和工具冲突规则执行。这个做法仍然只有一份对话。只有当你还需要“第二章的编辑自己读、自己追问，稍后交回一份报告”时，才有独立子会话要管理。[本版 AgentRunner 的并发设置](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-agent/src/agent/runner.rs)

## Rig 家族里由谁负责哪一层

| crate | 它提供什么 | 在哪儿会遇到 |
| --- | --- | --- |
| `rig-core` | 消息、模型、工具和效果的公共类型，供应商适配 | 前六篇的模型，两种运行时的共同基础 |
| `rig-agent` | `AgentBuilder`、`AgentRunner`、工具循环、类型化回答 | 刚写完的命令行程序 |
| `rig-memory` | 保存和读取会话日志所需的接口与实现 | 第 04 篇的磁盘目录，桌面端则接自定义存储 |
| `rig-ecs` | 用 Bevy ECS 驱动 agent、轮次和调用，提供调度阶段与观察点 | 多个 agent 在同一应用中运行 |
| `rig-harness` | 在 ECS 上组合宿主能力，例如插件组、命令、时钟和插件加载 | 可以使用成套宿主，也可以挑选所需部件 |
| `rig-basics` | 包括 `SubagentsPlugin` 在内的现成插件 | `task`、`message`、`wait` 的具体实现 |

前六篇用了经典运行时。桌面案例直接从 ECS 装配运行时，两者共享 Rig 的基础类型。学到这里无需把 `AgentBuilder` 嵌进每个 ECS 实体里。[rig-agent API](https://docs.rs/rig-agent/0.47.1/rig_agent/) · [ECS 内核](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-ecs/src/lib.rs) · [Harness 插件组](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-harness/src/lib.rs) · [子任务插件](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/plugins/rig-basics/src/subagents.rs)

**ECS** 是 Entity、Component、System 的缩写。实体是一个可寻址的对象，例如“负责第二章的 agent”；组件是关联在它身上的数据，例如 `AgentId`、`Conversation`、`ToolAccess`；系统是一段读取并推进这些数据的逻辑，例如把新消息加入下一次模型请求。`World` 是持有这些实体和资源的容器。模型等待网络时，其他实体仍可被推进。

```mermaid
flowchart TD
    W["一个 Bevy World"] --> P["父 agent：自己的会话与工具权限"]
    W --> A["子 agent A：第一章"]
    W --> B["子 agent B：第二章"]
    P -->|"task：任务说明"| A
    P -->|"task：任务说明"| B
    A -->|"报告"| P
    B -->|"报告"| P
    A -.->|"启用 peers 时可发消息"| B
```

## 一次委派，看三个 API 就够了

下面的 JSON 是传给原生 `task` 工具的**参数示例**。为便于与第 03 篇对照，假设宿主已经向父 agent 注册了 `read_chapter`。经典命令行示例只注册了查章工具；本节的三个协作工具来自 ECS 插件。可以对照阅读上游实际的参数结构。[task、message、wait 的实现](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/plugins/rig-basics/src/subagents/tools.rs)

```json
{
  "description": "第二章的灯",
  "prompt": "读取第二章，找出点灯的人和灯的颜色。返回章号和一段可核对的连续原文。遇到缺章请明确报告。",
  "tools": ["read_chapter"]
}
```

1. **`task` 创建独立会话。** `description` 是给人看的短标题；`prompt` 写足子任务需要知道的信息。`task` 先返回新 agent 的 ID，报告随后抵达。省略 `tools` 时按插件与宿主配置继承可用工具；显式列出时可收窄业务工具。通信工具另有插件规则。允许使用的工具始终受父级权限约束。
2. **`message` 继续同一个会话。** 参数形如 `{"agent":"实际返回的ID","text":"请补上一句原文"}`。因此它能在上一次阅读的基础上继续。同一父级下、同样开启 `peers` 的子任务还可互发消息。`model`、`effort` 可在派发时指定模型和推理档位，是否可选取决于宿主配置和模型能力。
3. **`wait` 等目标的消息。** 参数形如 `{"agent":"实际返回的ID"}`。父级如果还有别的独立工作，可以先做；确实依赖这份报告时再等待。插件会拒绝互相等待形成的环。跟进一份报告时传真实的子 agent ID；“第二章的灯”只是标题。

这里的父子通信通过**同进程的 Rig 消息和报告**完成。A2A 是另一种用于 agent 之间互操作的协议。CastGlean 的这条调用链里无需部署 A2A 服务。另一个容易混淆的词是 AG-UI，它在桌面案例里负责把任务状态呈现给用户，第 08 篇会追踪这条路径。

## 把名词对回实际装配顺序

读 CastGlean 的 `launch` 函数时，可以顺着下面四个 API 往下走。这里给的是源码导读，省去了宿主初始化参数。[运行时装配](../../src-tauri/src/ai/ecs/runner.rs)

| 顺序 | 在源码里找 | 这一行解决的问题 |
| --- | --- | --- |
| 1 | `app.add_plugins(...)` | 将 `AgentPlugin`、`SessionLogPlugin` 等系统装入同一个应用 |
| 2 | `rig_harness::load::<SubagentsPlugin>(...)` | 安装子任务行为。宿主还需把协作工具放进 agent 可用的集合 |
| 3 | `spawn_root(...)`、`ToolAccess::only(...)` | 构造根 agent，为实体赋予连接、指令、会话和工具访问范围 |
| 4 | `Deliver::new(...)` | 把用户输入投递给已定位的实体，调度循环开始推进它的回合 |

**练习。** 给“两章各出一份导读”另写第一章的任务说明。然后加一个新要求：“比较两章中光线的变化”。这个比较应该交给谁？一种拆法是让两个子任务各自提交本章观察和引文，再由同时看得到两份报告的父任务比较。若第二章还没到，父任务仍能核对第一章的出处；做最终比较时才需要两份结果。

[上一篇](06-reader.md) · [系列目录](README.md) · [下一篇：跟踪两章并行分析](08-castglean.md)

# 04 · 关掉程序，它还记得吗

你先说“我把第二章叫作灯塔章”，关掉程序，明天回来问“我给它起了什么名字？”要让模型有依据，旧消息得经过两个步骤：上一轮被保存，这一轮被选中并放回请求。只要能检查模型实际收到的消息，就能把这两个步骤验证清楚。

先分清三个容易混在一起的概念。**历史**是已经发生的消息；**上下文**是这次请求实际提供给模型的材料，包括必要的历史、指令、工具说明和当前问题；**会话 ID** 是应用用来定位一段历史的名字。一条消息可以还在磁盘上，却没有被放进这次请求。

```mermaid
sequenceDiagram
    participant P as 第一次启动
    participant S as 磁盘会话 dock
    participant N as 第二次启动
    participant M as 模拟模型
    P->>M: 我给第二章起名叫灯塔章
    M-->>P: 已读
    P->>S: 保存这一问一答
    N->>S: 根据会话名 dock 取回历史
    S-->>N: 上一问和上一答
    N->>M: 上一问、上一答、今天的新问题
```

## 用三次启动做对照

在 `chapter-guide` 根目录执行下面的命令。`rig-memory` 的 `fs` feature 提供 `DirStore`，用本地目录保存日志。本例把实验数据写到本项目的 `target/reader-memory`。

```sh
cargo add rig-memory@=0.47.1 --features fs
```

新建 `src/bin/remember.rs`。为了让你看见记忆到底从哪里来，这次我们把请求中的消息打印出来，请只用练习文字。

```rust
use rig_agent::AgentBuilder;
use rig_core::test_utils::MockCompletionModel;
use rig_memory::DirStore;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let session = args.next().expect("需要会话名");
    let question = args.next().expect("需要用引号包住的一条消息");
    let model = MockCompletionModel::text("已读。");
    let guide = AgentBuilder::new(model.clone())
        .memory(DirStore::open("target/reader-memory")?)
        .conversation(session)
        .build();
    guide.prompt(question).await?;

    let requests = model.requests();
    let history = &requests[0].chat_history;
    println!("本次发给模型的历史消息数：{}", history.len());
    println!("{}", serde_json::to_string_pretty(history)?);
    Ok(())
}
```

在同一目录连续运行三次。第一次做实验用新会话名；重复实验时把两处 `dock` 换成同一个新名字，`bridge` 换成另一个新名字。

```sh
cargo run --bin remember -- dock "我把第二章叫作灯塔章。"
cargo run --bin remember -- dock "我给它起了什么名字？"
cargo run --bin remember -- bridge "我给它起了什么名字？"
```

| 启动 | 打印的消息数 | 展开 JSON 后应看到什么 |
| --- | --- | --- |
| 新会话 `dock` | 1 | 当前用户说的“灯塔章” |
| 再开 `dock` | 3 | 上次用户的命名、助手的“已读。”、本次追问 |
| 新会话 `bridge` | 1 | 只有追问，里面没有“灯塔章”这个名字 |

这三次都是全新的进程，且每次都重新构造 agent。第二次请求里出现了上一轮的文字，说明产生连续感的是 **`.memory(store)` 决定存在哪里，`.conversation(id)` 决定读哪段记录**。即使模型说出旧名字，也得看请求才能区分它是读到了历史，还是碰巧猜中。[本版持久聊天示例](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-agent/examples/persistent_chat.rs) · [Rig 会话记忆指南](https://rig.rs/docs/concepts/memory/)

## 当一段会话太长

模型一次能接收的输入和生成的输出都有容量限制，通常用 **token** 计量。一个 token 是模型分词后的单位，中文一个字和一个 token 没有固定换算关系。随着 `dock` 的消息变多，重新发送过往全文会占用上下文空间。可以选取最近几轮，或把较早内容压缩成摘要。摘要可能漏掉细节，因此应用仍要能回原始章节核实引文。

| 下次要找什么 | 适合从哪里找 | 导读员里的例子 |
| --- | --- | --- |
| “我刚才给这章起了什么名字？” | 当前会话历史 | `dock` 里的用户命名 |
| “第二章的灯到底是什么颜色？” | 有明确身份的原始数据 | `read_chapter(2)` |
| “整本书里哪里提到过夜间引航？” | 先检索相关片段，再随问题交给模型 | 按关键词或语义找到候选段落，答复时附出处 |

第三种做法叫**检索增强生成（RAG）**。检索负责缩小要读的范围，生成模型负责组织答案。向量检索只是找候选片段的一种办法；对于已经知道章号的问题，直接按章读更容易核对。到了桌面应用，CastGlean 还会把已发布的章节结果独立存进数据库，让项目可以查到哪份结果已经生效。

[上一篇](03-tools.md) · [系列目录](README.md) · [下一篇：把回答变成读书卡](05-structured-output.md)

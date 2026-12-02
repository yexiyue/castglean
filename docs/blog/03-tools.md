# 03 · 教它翻书：一次提问为什么会调用两次模型

本章的书里有一句“阿青走进灯塔，点亮了蓝色的灯”。这句话起初只存在于 Rust 程序里。我们要追踪它什么时候第一次出现在模型收到的消息中。

所谓**工具调用**，中间有一次交接。模型先给出工具名、参数和调用 ID，好比说“请帮我执行 `read_chapter(number=2)`”。真正能读本地数据的是你的代码。Rig 把这次调用交给已注册的函数，把结果和同一个调用 ID 对上，再把更新后的消息送给模型。

```mermaid
sequenceDiagram
    participant Q as 读者
    participant A as Rig
    participant M as 模型
    participant T as read_chapter
    Q->>A: 第二章的灯是什么颜色
    A->>M: 问题和可用工具的说明
    M-->>A: call-1 请求 read_chapter，章号 2
    A->>T: 解析参数，执行 Rust 函数
    T-->>A: 阿青走进灯塔，点亮了蓝色的灯
    A->>M: 附上 call-1 的结果，再问一次
    M-->>A: 第二章的灯是蓝色的
    A-->>Q: 返回最终文本
```

## 写一个只读工具

在项目根目录运行以下命令。`serde` 负责把 JSON 变成 Rust 数据；`serde_json` 帮我们构造和检查 JSON。新建 `src/lib.rs`，放入下面的完整代码。这个文件会成为项目的共享库，后面几个入口都能用到它。

```sh
cargo add serde --features derive
cargo add serde_json
```

```rust
use rig_agent::tool::{Tool, ToolContext};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io;

pub struct ReadChapter;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChapterArgs {
    pub number: u32,
}

impl Tool for ReadChapter {
    const NAME: &'static str = "read_chapter";
    type Args = ChapterArgs;
    type Output = String;
    type Error = io::Error;

    fn description(&self) -> String {
        "按章号读取示例书的原文。回答有关某一章的问题前先查此工具。".into()
    }

    fn parameters(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "number": {"type": "integer", "description": "章号，从 1 开始"}
            },
            "required": ["number"],
            "additionalProperties": false
        })
    }

    async fn call(&self, _ctx: &mut ToolContext, args: ChapterArgs) -> Result<String, io::Error> {
        match args.number {
            1 => Ok("《靠岸》：小船收了帆，慢慢贴住码头。".into()),
            2 => Ok("《点灯》：阿青走进灯塔，点亮了蓝色的灯。".into()),
            _ => Err(io::Error::new(io::ErrorKind::NotFound, "示例书只有两章")),
        }
    }
}
```

`impl Tool for ReadChapter` 的意思是：“让这个类型遵守 Rig 的工具接口”。运行一次工具，依次会经过下面几道边界。

| API | 读者容易忽略的作用 |
| --- | --- |
| `NAME`、`description()` | 会出现在提供给模型的工具清单里。把“何时使用”写清楚，模型才有选择的依据 |
| `parameters()` | JSON Schema 描述合法调用的形状。这里要求一个名为 `number` 的整数字段 |
| `type Args` | 宿主把收到的 JSON 反序列化成 `ChapterArgs`。字符串 `"2"` 和数字 `2` 在 JSON 里类型不同 |
| `call(&self, ctx, args)` | 这里才真正读取数据。即使数字 `99` 能解析，`match` 也会查明书里没有这一章 |
| `Output`、`Error` | 声明执行成功或失败时的类型。运行时再把它们整理成可回送给模型的工具结果 |

`ToolContext` 是 Rig 给本次调用的上下文。这个小工具只依赖章号，所以代码用 `_ctx` 表示当前没有使用它。把两条原文放在工具里还有一个好处：模型拿到的是指定章的文字，无需在每次提问时把整本书塞进输入。[Rig 官方工具指南](https://rig.rs/docs/concepts/tools/) · [本版 Tool 接口](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-core/src/tool/contextual.rs)

## 看一眼第二次请求

新建 `src/bin/lookup.rs`。项目名 `chapter-guide` 在 Rust 导入时写成 `chapter_guide`。下面的脚本预先指定模型的两次选择；目录查询、参数解析、工具执行和消息回送仍由真实的 Rig 代码完成。

```rust
use chapter_guide::ReadChapter;
use rig_agent::AgentBuilder;
use rig_core::test_utils::{MockCompletionModel, MockTurn};
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = MockCompletionModel::from_turns([
        MockTurn::tool_call("call-1", "read_chapter", json!({"number": 2})),
        MockTurn::text("第二章点亮的是蓝色的灯。"),
    ]);
    let guide = AgentBuilder::new(model.clone()).tool(ReadChapter).build();
    let reply = guide.prompt("第二章的灯是什么颜色？").max_turns(3).await?;

    let requests = model.requests();
    let second_input = serde_json::to_string(&requests[1].chat_history)?;
    assert!(second_input.contains("阿青走进灯塔"));
    println!("{}（模型请求 {} 次）", reply.output(), reply.requests());
    Ok(())
}
```

```sh
cargo run --bin lookup
```

输出应为 `第二章点亮的是蓝色的灯。（模型请求 2 次）`。最值得看的是 `assert!` 那行。模型的最后一句本来就是脚本写好的，光看答案无法证明工具运行过。`model.clone()` 让模型和观察者共享同一份请求记录；`requests[1]` 是第二次请求。那里出现了只在工具中定义的原文片段，才说明调用链路走通。

**动手拆坏它。** 把脚本里调用的章号改成 `1`，保留最后那句“蓝色的灯”。再运行，断言会失败，因为实际取回了《靠岸》，虽然脚本仍想回答“蓝色”。还原为 `2`，把 `max_turns(3)` 改为 `max_turns(1)`。此时你只给了一次模型调用的机会；第一轮要求查书以后，已经没有下一轮留给模型阅读结果。完成实验后改回 `3`。

[上一篇](02-provider.md) · [系列目录](README.md) · [下一篇：关掉程序，它还记得吗](04-memory.md)

# 06 · 装好命令行导读员，再证明它真的查过书

这次把前三件事接起来：用户问问题，助手可以查两章书中的任意一章，同一会话可以继续追问。我们还想让读者在最终答案出现前知道“它正在查书”。这正是事件流有用的地方。

**普通请求** `.await` 等整轮结束，直接给 `PromptResponse`。**流式请求** `.stream()` 返回一串事件，你可以边取边展示。一个回复可以有很多文本片段，也可以夹着工具调用和结果。最先收到的那段内容未必就是整轮的答案。

```mermaid
sequenceDiagram
    participant R as 导读员运行时
    participant UI as 终端
    R-->>UI: ToolCall：模型请求查第二章
    R-->>UI: ToolResult：这次调用有了结果
    R-->>UI: 文本片段（本例跳过）
    R-->>UI: FinalResponse：可以展示完整答复
```

## 一份程序，两种运行方式

如果跳过了第 02 篇的联网操作，仍请按那篇为 `rig-core` 开启 `reqwest`，让这个文件内的真实模型分支也能编译。然后执行 `cargo add futures-util`，新建 `src/bin/reader.rs`。`StreamExt` 提供了从事件流逐项取值的 `next()`。

```rust
use chapter_guide::ReadChapter;
use futures_util::StreamExt;
use rig_agent::{AgentBuilder, agent::MultiTurnStreamItem};
use rig_core::providers::openai::OpenAI;
use rig_core::test_utils::{MockCompletionModel, MockStreamEvent as Event};
use rig_memory::DirStore;
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let (builder, question, session) = if let Some(question) = std::env::args().nth(1) {
        let model = OpenAI::from_env()?.completion(&std::env::var("RIG_MODEL")?);
        (AgentBuilder::new(model), question, "reader-live")
    } else {
        let model = MockCompletionModel::from_stream_turns([
            vec![
                Event::tool_call("read-2", "read_chapter", json!({"number": 2})),
                Event::final_response_with_default_usage(),
            ],
            vec![
                Event::text("第二章的灯是蓝色的。"),
                Event::final_response_with_default_usage(),
            ],
        ]);
        (
            AgentBuilder::new(model),
            "第二章的灯是什么颜色？".into(),
            "reader-demo",
        )
    };

    let guide = builder
        .preamble("你是章节导读员。涉及章内事实时先查原文，答复注明章号。")
        .tool(ReadChapter)
        .memory(DirStore::open("target/reader-memory")?)
        .conversation(session)
        .build();

    let mut events = guide.prompt(question).max_turns(4).stream();
    while let Some(event) = events.next().await {
        match event? {
            MultiTurnStreamItem::ToolCall { tool_call } => {
                println!("请求工具 {}", tool_call.function.name)
            }
            MultiTurnStreamItem::ToolResult { .. } => println!("已收到工具结果"),
            MultiTurnStreamItem::FinalResponse(reply) => println!("{}", reply.output()),
            _ => {}
        }
    }
    Ok(())
}
```

运行 `cargo run --bin reader` 即可离线体验。它走完整的流式工具循环，得到以下三行：

```text
请求工具 read_chapter
已收到工具结果
第二章的灯是蓝色的。
```

`tool_call.function.name` 提供工具名。`ToolCall` 表示调用已记入会话；`ToolResult` 表示调用有了结果，结果本身还可能包含错误。因此第二行只说“收到工具结果”。`FinalResponse` 到达后才打印最终文本。若之后改成逐字显示，要避免又把最后的全文追加一遍。`event?` 会把流中的错误传给调用者。[事件枚举和每种事件的时机](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-agent/src/agent/streaming.rs)

配好第 02 篇的环境变量，再把一个问题作为参数传入。下面两条命令会调用真实服务，两次运行都使用 `reader-live` 会话。演示模式保存到 `reader-demo`，演示里预设的答案不会混进真实对话。

```sh
cargo run --bin reader -- "第二章是谁点灯？请查原文。"
cargo run --bin reader -- "你刚才提到的人，点亮了什么颜色的灯？"
```

成功的观察标准是终端能显示真实发生的调用，且章号、人物与工具返回的原文可相互核对。真实模型是否主动调用、如何措辞都可能变化。若产品规定每次都要引用原文，应像第 05 篇那样由程序先读取和核验，工具描述单独承担不了这项保证。

## 给第一位使用者留下两项测试

新建项目根目录下的 `tests` 目录，把以下内容保存为 `tests/reader.rs`。第一项直接测试 Rust 函数，让“书里没有第九章”成为一个可判断的结果。第二项执行一次完整的 Rig 循环，核对第二轮收到的内容和调用身份。

```rust
use chapter_guide::{ChapterArgs, ReadChapter};
use rig_agent::{
    AgentBuilder,
    tool::{Tool, ToolContext},
};
use rig_core::test_utils::{MockCompletionModel, MockTurn};
use serde_json::json;

#[tokio::test]
async fn unknown_chapter_returns_not_found() {
    let error = ReadChapter
        .call(&mut ToolContext::new(), ChapterArgs { number: 9 })
        .await
        .expect_err("第九章不存在");
    assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
}

#[tokio::test]
async fn model_receives_the_page_before_answering() {
    let model = MockCompletionModel::from_turns([
        MockTurn::tool_call("r2", "read_chapter", json!({"number": 2})),
        MockTurn::text("蓝色。"),
    ]);
    let guide = AgentBuilder::new(model.clone()).tool(ReadChapter).build();
    let reply = guide.prompt("灯是什么颜色？").max_turns(3).await.unwrap();
    assert_eq!(reply.requests(), 2);
    let history = serde_json::to_string(&model.requests()[1].chat_history).unwrap();
    assert!(history.contains("阿青走进灯塔"));
    assert!(history.contains("r2"));
}
```

运行 `cargo test --test reader`，应有 **2 项通过**。第一项失败时，先查工具的业务逻辑；第一项通过而第二项失败时，检查注册名称、参数、回执以及轮数。二者都通过、真实模型却挑错工具时，再看描述能否区分用途，以及真实请求中究竟提供了哪些工具。这样排查，每一步都有可观察的对象。[Rig 官方测试指南](https://rig.rs/docs/concepts/testing/)

**毕业练习。** 给 `read_chapter` 的示例书添加题为《启程》的第三章，再写一项集成测试：让模拟模型请求第三章，验证下一次请求中出现该章独有的一句话。随后修改模拟模型的最终答案，再跑一次。只要原文仍被正确传递，这项链路测试就应通过；如果要评价答案质量，则需要另设一条关于答案的断言。能区分这两种测试，你已经掌握了从零构建单 agent 的完整路径。

[上一篇](05-structured-output.md) · [系列目录](README.md) · [下一篇：让两个 agent 协作](07-ecs.md)

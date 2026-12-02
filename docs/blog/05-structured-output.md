# 05 · 把回答变成读书卡：格式对了，原文也对吗

导读员会回答“阿青走进灯塔”了。现在你想在界面上做一张卡片，分别显示章号、人物和引文。自由文本适合人读，界面需要三个有名字、有类型的字段。这时可以把期望的输出形状写成 Rust 类型，让 Rig 将模型结果解析成它。

先预测一下这张卡能不能保存：`{"chapter":2,"person":"阿青","quote":"阿青走进蓝色城堡"}`。章号是整数，另外两项都是字符串，JSON 也合法。但原文写的是灯塔。如果这里直接写数据库，界面将会整整齐齐地显示一段伪引文。

```mermaid
flowchart TD
    S["读取第二章的正式文本"] --> M["把原文和读书卡格式交给模型"]
    M --> P{"能否解析成 ReadingCard"}
    P -->|不能| E["返回结构化输出错误"]
    P -->|能| V{"章号一致且引文存在吗"}
    V -->|否| X["报告原文不匹配"]
    V -->|是| D["展示候选读书卡"]
```

## 从 Rust 类型得到一张卡

沿用第 03 篇的共享工具。在项目根目录执行 `cargo add schemars@1`，然后新建 `src/bin/card.rs`。

```rust
use chapter_guide::{ChapterArgs, ReadChapter};
use rig_agent::{
    AgentBuilder,
    tool::{Tool, ToolContext},
};
use rig_core::test_utils::MockCompletionModel;
use schemars::JsonSchema;
use serde::Deserialize;

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ReadingCard {
    chapter: u32,
    person: String,
    quote: String,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let chapter = 2;
    let source = ReadChapter
        .call(&mut ToolContext::new(), ChapterArgs { number: chapter })
        .await?;
    let model =
        MockCompletionModel::text(r#"{"chapter":2,"person":"阿青","quote":"阿青走进灯塔"}"#);
    let guide = AgentBuilder::new(model).build();
    let card = guide
        .prompt_typed::<ReadingCard>(format!(
            "从第 {chapter} 章提取人物和一段连续原文。原文：{source}"
        ))
        .await?
        .output;

    if card.chapter != chapter || card.quote.is_empty() || !source.contains(&card.quote) {
        return Err("摘录与所选章节对不上".into());
    }
    println!("第 {} 章 · {} · {}", card.chapter, card.person, card.quote);
    Ok(())
}
```

```sh
cargo run --bin card
```

你应当看到 `第 2 章 · 阿青 · 阿青走进灯塔`。这个程序先按明确的章号直接调用 `ReadChapter.call(...)`，再让模型提取字段。这里由程序决定顺序。第 03 篇的问题需要模型自行选择工具；这次已知一定要取哪章，把这个决定写进 Rust 可以少一次模型往返。

- `#[derive(JsonSchema)]` 让 Rig 能根据 `ReadingCard` 构造描述输出形状的 schema；`Deserialize` 告诉 Rust 怎样从 JSON 读出这张卡。`deny_unknown_fields` 使拼错或多出的字段在解析时暴露出来。
- `prompt_typed::<ReadingCard>(...)` 请求指定类型的结构化输出。`.await?.output` 取得类型为 `ReadingCard` 的值；之前普通 `prompt` 的 `.output()` 则给出文字。本例的模拟模型直接提供 JSON，调用真实模型时还需确认供应商和所选模型支持相应输出能力。
- `card.chapter != chapter` 和 `source.contains(&card.quote)` 属于应用的业务校验。模型即使完全遵守 JSON 形状也得经过它们。包含关系只能证明这段字确实出现过；同一句出现两次时，还需要位置才能唯一定位。人物究竟是谁，也需要上下文或人工复核。[本版 typed run 的实现](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-agent/src/agent/typed.rs)

**分别触发两种错误。** 首先只把模拟响应里的 `"chapter":2` 改成 `"chapter":"二"`。程序会在取得 `ReadingCard` 之前报错。复原后，只把模拟响应里的“阿青走进灯塔”改成“阿青走进蓝色城堡”。这次类型能解析，拒绝它的是我们写的原文校验。两种错误发生在不同位置，也应该用不同方式修复。

若模型偶尔生成无法解析的结构，可以在 typed runner 上设 `.retries(1)` 允许一次额外尝试。重试会重新运行这一尝试，可能再次调用模型或工具。读原文可以重复；若工具会写入正式批注，应用就要能识别重复提交。第 08 篇会看一次真实的章节去重。

[上一篇](04-memory.md) · [系列目录](README.md) · [下一篇：装好命令行导读员](06-reader.md)

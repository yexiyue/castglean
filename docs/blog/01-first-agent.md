# 01 · 让第一个 agent 开口

想象你在写一个阅读器上的“概括本段”按钮。读者已经选好了文字，按下按钮，模型读一遍，给出一句摘要。这一步只需要一次文本生成。等读者改问“第二章的灯是什么颜色”，程序还得决定要不要取书、取哪一章、拿到结果后要不要继续。这时就有了构建 agent 的理由。

这里的**模型**接收一组消息，生成下一条内容；**agent**把模型、长期指令和可用工具放在一起；**运行时**负责推动一次提问走到结束。在第一篇里先让它走最短的一条路：问一句，答一句。为了看清调用过程，我们用一份脚本扮演模型。

## 从一个空目录开始

安装 Rust 工具链，打开终端，确认下面两个命令都能输出版本。`rustc` 是编译器，`cargo` 负责创建项目、安装依赖和运行程序。本文使用 Rust 2024 edition，Rig 0.47.1 声明的最低 Rust 版本为 **1.97.1**。若用 rustup 管理工具链且版本较旧，执行 `rustup update stable`。[Rust 安装说明](https://www.rust-lang.org/tools/install) · [rig-core 的版本要求](https://docs.rs/crate/rig-core/0.47.1/source/Cargo.toml)

```sh
rustc --version
cargo --version
cargo new chapter-guide
cd chapter-guide
```

打开 `Cargo.toml`，保留已有的 `[package]`，在已有的 `[dependencies]` 下加入这三行。后面几篇都在这个目录继续。

```toml
rig-core = { version = "=0.47.1", features = ["test-utils"] }
rig-agent = "=0.47.1"
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

`rig-core` 提供模型接口和练习用的模拟模型；`rig-agent` 提供把它们组装起来的运行时；`tokio` 负责在 Rust 中执行异步任务。`test-utils` 是显式启用的可选功能，这里放在普通依赖里，因为我们要用 `cargo run` 直接运行演示。

把 `src/main.rs` **整个替换**为下面的代码。

```rust
use rig_agent::AgentBuilder;
use rig_core::test_utils::MockCompletionModel;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model = MockCompletionModel::text("船已靠岸。");
    let guide = AgentBuilder::new(model)
        .preamble("你是章节导读员，用一句中文概括给定片段。")
        .build();

    let reply = guide.prompt("小船收了帆，慢慢贴住码头。").await?;
    println!("{}", reply.output());
    println!("模型请求次数：{}", reply.requests());
    Ok(())
}
```

```sh
cargo run --bin chapter-guide
```

首次编译可能需要一会儿。最后两行应为：

```text
船已靠岸。
模型请求次数：1
```

## 慢放这几行代码

如果你也是第一次读 Rust，先认四个记号就够了。`use` 把库里的名字引入当前文件；`let` 给一个值起名字；`AgentBuilder::new` 的双冒号表示按类型找构造方法；`guide.prompt` 的点表示对已经得到的对象调用方法。`#[tokio::main]` 让这个程序入口能等待异步操作，所以后面可以写 `.await`。

```mermaid
sequenceDiagram
    participant U as 用户程序
    participant B as AgentBuilder
    participant A as 建好的 Agent
    participant M as 模拟模型
    U->>B: 提供模型，设置长期指令
    B-->>U: build 返回 Agent
    U->>A: prompt 提交选中的片段
    A->>M: 发送本轮输入
    M-->>A: 返回一条文本
    A-->>U: PromptResponse
```

- `AgentBuilder::new(model)` 选定模型。可以把 builder 理解成尚在填写的配置单。`.preamble(...)` 写入这个助手每次工作时遵循的指令，比如“只概括原文”。`.build()` 结束配置，得到一个可重复使用的 `Agent`。
- `guide.prompt(...)` 为**这一次**提问创建 `AgentRunner`。可以在它上面继续加本次的设置。`.await` 才让异步运行推进到结果；后面的 `?` 表示遇到错误就从当前函数返回。
- `reply.output()` 取最终文本。`reply.requests()` 数本轮成功完成的模型请求。后面即使用户只问一句，你也会看到这个数变成二。[Agent API](https://docs.rs/rig-agent/0.47.1/rig_agent/agent/) · [PromptResponse 的实现](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-agent/src/run/response.rs)

**做个一分钟实验。** 只改 `prompt` 里的文字为“把上一句翻译成英语”，再跑一次。答案仍是“船已靠岸。”。再改 `MockCompletionModel::text(...)` 里的文字，输出就变了。前者决定程序送出什么，后者预先写好了这次实验收到什么。你已经跑通真正的 Rig 调用，可以把“程序能否工作”和“模型会如何回答”拆成两个可检验的问题。

[系列目录](README.md) · [下一篇：换上真正的模型](02-provider.md)

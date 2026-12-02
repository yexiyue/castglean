# 02 · 换上真正的模型

上一章换掉问题，回答却没有变。现在保持 `AgentBuilder → prompt → output` 这条路径，把产生下一条消息的一端换成在线模型。你可以先编译本章，等有可用账户再发请求。

## 四个名字，对应四件事

| 名称 | 在这次运行中负责什么 |
| --- | --- |
| Provider（供应商） | 提供能处理模型请求的远端服务。这里以 OpenAI 为例 |
| Client（客户端） | 本地保存如何连接、如何验证身份以及如何发送请求的配置 |
| Completion model（生成模型） | 把这次请求交给所选模型，产生下一条文本或工具调用 |
| Agent | 把指令、用户输入和工具整理成请求，决定何时需要下一次调用 |

```mermaid
sequenceDiagram
    participant U as 命令行
    participant A as Rig Agent
    participant C as Provider 客户端
    participant P as 远端模型服务
    U->>A: 这段话讲了什么
    A->>C: 消息和本次配置
    C->>P: 带认证的 HTTP 请求
    P-->>C: 服务端响应
    C-->>A: Rig 的统一模型响应
    A-->>U: 最终文本
```

客户端可以创建多个模型句柄。`completion(...)` 选择本次使用的模型 ID，通常由服务商控制台提供。在这一步本地并没有下载模型权重。图里真正可能产生按量费用的，是发往服务端的请求。

**模型怎样得出一句摘要？** 可以先把生成想成逐小段续写。输入的指令和原文被编码成 token，模型根据已有内容估计下一个 token，再把选出的内容接回去继续生成。因此“小船抵达码头”和“船靠岸了”都可能是合理的回答。供应商会把这一轮生成封装成响应。下一章里你会见到另一种响应内容：模型生成一个工具名和一组参数，接下来的读取动作就能交给 Rust。

## 增加一个联网入口

在 `Cargo.toml` 里把原来的 `rig-core` 行改成下面这样。`reqwest` 启用 HTTP 传输，默认 feature 已含 `rustls`。保留 `test-utils`，前一章的离线入口仍能运行。

```toml
rig-core = { version = "=0.47.1", features = ["test-utils", "reqwest"] }
```

在 `src` 下新建 `bin` 目录，再新建 `src/bin/live.rs`。Cargo 把这个文件当成名为 `live` 的另一个可执行程序。

```rust
use rig_agent::AgentBuilder;
use rig_core::providers::openai::OpenAI;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let model_id = std::env::var("RIG_MODEL")?;
    let provider = OpenAI::from_env()?;
    let guide = AgentBuilder::new(provider.completion(&model_id))
        .preamble("你是章节导读员。只根据给定片段，用一句中文概括。")
        .build();
    let reply = guide.prompt("小船收了帆，慢慢贴住码头。").await?;
    println!("{}", reply.output());
    println!("本次成功的模型请求：{}", reply.requests());
    Ok(())
}
```

先运行 `cargo check --bin live`。这个命令只检查编译。要实际发送请求，请在同一个终端会话中设好两个环境变量：

| 环境变量 | 谁读取 | 该填什么 |
| --- | --- | --- |
| `OPENAI_API_KEY` | `OpenAI::from_env()` | 你自己的 API 密钥。可以通过终端的隐藏输入设置 |
| `RIG_MODEL` | 本例中的 `std::env::var` | 你的账户有权调用的实际模型 ID。这个变量名是本教程约定的 |

例如在 macOS 默认的 zsh 中，下面的第一行执行后等待你输入密钥，输入时屏幕不会回显。把模型 ID 的占位文字换成自己账户里的值。

```sh
read -rs 'OPENAI_API_KEY?请输入 API 密钥，输完按回车：'
export OPENAI_API_KEY
export RIG_MODEL='替换为你的模型ID'
cargo run --bin live
```

设好两个变量后，Windows PowerShell 或其他 shell 的运行命令也是 `cargo run --bin live`。输出的第一行可能是“小船收帆靠上了码头”，具体措辞由模型生成。第二行来自 Rig 的计数器。把原文里的“小船”改成“渡轮”，再观察真实模型是否跟着改变。

## 怎样定位第一处错误

如果提示环境变量不存在，从 `RIG_MODEL` 和 `OPENAI_API_KEY` 查起。HTTP 401 表示请求到了服务端，先核对凭据；收到“model not found”时核对服务商的实际模型 ID 和账户权限。若编译器找不到客户端或传输相关方法，再回头看 Cargo feature。用这张图沿请求走一遍，就能判断问题出在本地配置、网络请求，还是生成的内容。[OpenAI 客户端源码](https://github.com/0xPlaygrounds/rig/blob/f4d73dacdfabb3d9daa3f1de091efa490a84c601/crates/rig-core/src/providers/openai/mod.rs) · [Rig 模型与客户端概念](https://rig.rs/docs/concepts/)

现在试着只问“第二章的灯是什么颜色”，不提供正文。即便答案碰巧正确，也没有查书依据。下一篇要解决的就是这一步。

[上一篇](01-first-agent.md) · [系列目录](README.md) · [下一篇：教它翻书](03-tools.md)

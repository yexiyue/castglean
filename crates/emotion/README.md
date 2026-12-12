# castglean-emotion

在 CPU 上用 Candle FP32 分类一段中文及其前文。本包只负责离线资源校验与推理，不修改工程或音频。

## 本地资源

使用 [liudev/roberta-multilabel-28-3-classes 的固定快照](https://huggingface.co/liudev/roberta-multilabel-28-3-classes/tree/aa4b9cec80d21619fa17e6e9eafd8cdb1b7dd10c)。宿主使用已有的模型管理和共享 Hub 缓存。下载、盘点和推理共用[资源清单](src/files.rs)中的 `MODEL_ID`、`REVISION` 与 `FILES`，推理库没有下载器或自己的缓存。

- `config.json` 定义 12 层 BERT、768 维隐藏向量及分类顺序。
- `tokenizer.json` 提供 WordPiece 词表和预处理规则。
- `model.safetensors` 为 409,189,420 字节的原始 FP32 权重。加载时将 LayerNorm 的 weight 和 bias 映射到 gamma 和 beta。

宿主按 `FILES` 顺序把解析好的三个文件路径传给 `Classifier::load_files`。路径可指向不同目录中的缓存文件，无需复制、重命名或组装快照目录。已有本地快照目录时可直接用 `Classifier::load(dir)`，内部复用同一加载入口。

`ModelFile::verified` 用于流式离线盘点。文件缺失、大小或摘要不符时返回 `Ok(false)`，其他读取错误交给调用方处理。加载时再次校验实际送入模型的字节，防止盘点后文件发生变化。

模型卡未明确再分发许可。仓库不提供模型文件，发布应用前须另行核实授权。更新快照时同时核对模型结构、特殊 token、标签顺序、[逐标签阈值](src/prediction.rs)和参考结果。

## 调用

在使用方的 Cargo.toml 中引入本地路径依赖。Candle 版本由最终构建根的 `[patch.crates-io]` 决定，保持和本包及 src-tauri 相同的 fork 与 revision。

```rust
use castglean_emotion::{Classifier, Error, Input};
use std::path::Path;

fn classify(dir: &Path) -> Result<(), Error> {
    let model = Classifier::load(dir)?;
    let result = model.predict(Input {
        context: "站台上，他终于看见了失散十年的妹妹。",
        text: "“你来了。”",
    })?;
    for (label, score) in result.emotions().chain(result.tones()) {
        println!("{label} {score:.3}");
    }
    Ok(())
}
```

加载与推理均同步。在后台线程复用一个实例，调用方负责选取有限前文、切段、保护人工修改和处理取消。库不改进程线程配置。推理过程如下。

1. 将前文与目标分别分词，按 `[CLS] 前文 [SEP] 目标 [SEP]` 组成句对。总预算 256 token，超出时裁掉最早的前文。目标为空或超过 253 token 时返回带下标的错误，调用方可按正文边界重新切分。前文的分词发生在裁剪前，不应传入整本书。
2. `predict_batch(&[Input { ... }, ...])` 一次处理 1–8 条，按最长输入右侧补齐。结果按原顺序返回，任一输入失败则整批失败。相近长度可一起测，长短悬殊时优先逐条。
3. `scores()` 按 `LABELS` 顺序返回 31 个独立 sigmoid 分数。`emotions()` 与 `tones()` 分别筛选 28 类情绪和 3 类基调，允许多选。空结果表示没有过阈值的标签，与明确的 neutral 不同。分数未标定为表演强度，不能直接当作 TTS 参数。

## 验证

从本目录运行。普通测试不读取权重。显式真机测试和基准使用调用方准备的资源。输入样例均为自写文本。

```powershell
cargo test --locked --release
$env:CASTGLEAN_EMOTION_DIR = 'D:\models\liudev'
$env:RAYON_NUM_THREADS = '8'
cargo test --locked --release --test local -- --ignored
cargo run --locked --release --example measure -- $env:CASTGLEAN_EMOTION_DIR tests/fixtures/paragraphs.json 1 3
```

`measure MODEL_DIR INPUT_JSON BATCH ROUNDS [SCORES_JSON]` 读取非空的 `[{"context":"前文","text":"目标"}]` 数组。最后一个参数可将预热时各项的 31 个分数按顺序保存，供外部比对。请指定新的输出文件。标准输出仅含 JSON 度量，分别记录加载、首条、全量预热和各热轮毫秒数。所有热轮与预热逐位对比，失败时退出。详见[测量记录](../../openspec/changes/add-local-emotion-inference/validation.md)。

# 中文官方音色制作与快照复验

## 当前批次

[首期核验](first-edition.md)列出实际入选的 22 声、非商业条款、85 条实测可用组合与 3 条排除组合。下述 32 声排期保留为完整目标。

已完成[六组候选和统一盲听包](candidate-round.md)，含 32 个位置、194 条原声、两种克隆各 776 条。盲听包仅交给获准的听评者。匿名顺序、回读结果与偏好留在制作端。正式制作和公开分发继续逐声核对，不把盲听偏好自动写入评分表，也不把盲听 ZIP 当成应用可安装的包。

下方「制作单」的双评流程适用于评分发行。首次四声工程对照、本轮匿名初选、正式音色包分别留档，不能把同一条录音重复计作两个位置。

## 入选发行

首批按发行人的[单人定稿](candidate-round.md#2026-12-20-首期定稿)确定 22 个位置，留空项不替补。技术验证和逐声用途授权独立于选声。参考、试听、逐字稿、资产身份与组别由 [selection.py](../../../tools/official-voices/selection.py) 核对。分批目录仍为 v1，单声包为 v3。

在仓库根目录执行下列步骤。`NEW_EDITION` 是尚未使用的发行号。参数都是制作端路径或预先核对的摘要。第一步校对完整盲听记录，生成未放行的隔离试装包、私有疑点和有序名单。随后核实授权范围及每份制作单摘要，第二步再读取已确认的授权记录，核对同稿补验的修订、种子、录音、回读、耗时及试验设备。按实际批次逐个添加 `--cpu` 和 `--recheck`，不能用合成计时推断听感分。

```bash
python3 -B tools/voice-benchmark/prepare_release.py "$PAIRED" "$ROUND" "$BALLOT" "$EDITION"
python3 -B tools/voice-benchmark/issue_release.py "$EDITION" "$SELECTION_SHA" \
  "$APPROVAL" "$APPROVAL_SHA" "$REVIEWED" \
  --cpu "$QWEN_CPU" --cpu "$VOXCPM_CPU" \
  --recheck "$QWEN_METAL_RETRY" --recheck "$VOXCPM_METAL_RETRY" --recheck "$VOXCPM_CPU_RETRY"
python3 -B tools/official-voices/voices.py build "$REVIEWED" "$OUTPUT" selected "$NEW_EDITION" 0.1.0 \
  --selection "$EDITION/selection.json" "$SELECTION_SHA"
python3 -B tools/official-voices/voices.py check "$OUTPUT" "$CATALOG_SHA" \
  --selection "$EDITION/selection.json" "$SELECTION_SHA"
```

[发行复核](../../../tools/official-voices/release_review.py)只投影公开字段。单人定稿的实测组合用 `tested`，包含参考时长和采样率。短句、数字、长句和情绪句在相同设备回读有重点差异时须换种子重试。仍有重点差异的组合记为 `failed`，不参与自动推荐。两人评分路径才允许 `passed` 和均分。对原声的识别疑点单独列出。模型卡标注的权重许可与发行人确认的音频许可分别保留。

## 制作单

[32 声排期表](../../../tools/official-voices/plan.json)按位置列出目标音质。旁白 4 声、青年男女各 6 声、成熟男女各 5 声、特色 6 声。[四声试验](pilot-screening.md)取 narrator-01、narrator-02、young-m-01、young-f-01，完成审核后才计入完整批次。位置 ID 用于分组，实际录音身份由 asset 和声音摘要共同辨别。替换参考时必须换 asset，核对历史目录后再发布，保留旧引用。工具校验单个快照的唯一性，复验时可另外指定历史快照做交叉检查。

[私有试样工具](../../../tools/voice-benchmark/draft.py)从已复验的工程轮次生成两组独立的单声 v3 包，每组四份，另留私有制作草稿和对照音频。只用于本机导入验证。草稿中 `trial.candidate` 指试验样本，正式 `selected`、`asset`、候选取舍、许可、人工复核和评分保留空值。技术实测不会自动设置 `passed`。不要复制试样身份、私有目录或盲听原表至发行目录。

在仓库外的私有目录为每声复制一份[制作、授权与评分模板](../../../tools/official-voices/template.json)，命名为 `<id>.json`，另放 `<id>.wav` 和 `<id>.preview.wav`。示例命令从仓库根目录执行，需要 Python 3.10+、Rust 1.89+ 和同级 TaleChime 源码。

1. 填写位置 id、独立资产 asset（小写字母、数字、连字符、下划线，最多 64 字符）、公开名称和画像。engine 填设计引擎，授权录音填 null。每声至少三份可用候选，编号和录音都须不同。记录模型修订、参数、种子（不支持填 null）、原创设计、公开脚本、取舍及各自的 `referenceSha256`。`selected` 对应的脚本和录音摘要须分别与逐字稿和最终参考 WAV 一致。技术失败可以附 `technicalRejection` 和 `rawSha256` 留档，不得入选或计数。
   公开画像的年龄感、音域、音质或标签应含排期表的目标特征。青年和成熟组须匹配男声或女声及相应年龄感，成熟组也允许标注中年。[制作检查](../../../tools/official-voices/production.py)与[目录复验](../../../tools/official-voices/voices.py)使用同一规则。匿名下载先验证目录，遇到矛盾的公开画像或克隆用途就停止读取成员文件。录音是否符合描述仍由评审判断。
2. 复核人在私有档案逐项核对下表，proof 各填可追查的凭据索引，reviewer 记录复核人。任何一项缺失、待定、过期或受限到无法覆盖实际用途均暂停。工具仅核验字段和声明，无法确认凭据真实性或授权效力。

| proof 字段 | 人工核对范围 |
| --- | --- |
| redistribution | 原始来源、模型修订及输出条款、录音人同意、参考和逐字稿公开再分发 |
| preview | 试听脚本、合成样本公开播放、下载和缓存 |
| cloning | 允许用户把参考交给目标模型克隆 |
| synthesis | 生成朗读及其允许的用途、限制和署名 |

3. license 填可公开的来源 source、署名 attribution 和条件 terms。核查所有公开字段、文稿、音频和失败原因均可发布。禁止把凭据、私有文本或个人信息放入公开字段。
4. 固定单人无配乐、无明显底噪的录音，逐项确认 checks。制作工具限定标准 44 字节头的单声道 PCM16 WAV，8–96 kHz，参考 1–60 秒，试听 1–30 秒。自动拒绝全静音、满幅采样和非标准附加块。人工另听削波、噪声和异常停顿。使用 `shasum -a 256` 将复核文件摘要填入 referenceSha256 和 previewSha256。
5. 每个 matrix 组合分别填写引擎、型号、精确修订、语言 zh、设备和用途。通过项限 `cpu` 或 `metal` 上的 `clone`。只做设计或设备未知的记录不能作为通过项。以与参考不同的短对白、长旁白、数字人名、跨段情绪句实合成。记录目标引擎允许的 rates（Hz）和 minMs、maxMs。对照原稿和时长听检串读、错漏、重复、漂移，混排相近声音做同组辨识。每项通过才勾选对应布尔值。保留私有对照录音及评审原表。
6. 隐藏模型和人选后交两人独立评分。ratings 各填不同评审代号，scores 依次为自然度、身份稳定性、角色适配，1 至 5 整数，逐项均分至少 4。任一项未达标或有混淆等问题记 failed 并写可公开的 reason。未测记 untested。只有 passed 可作试听和推荐依据。previewIndex 为实合成试听在矩阵中的从零开始的下标，previewScript 填试听稿。每声至少一个组合通过。

## 2026-12-19 试验批次的来源核对

按实际修订匿名读取下列模型卡，记录 README 原始字节的 SHA-256，便于复核人核对同一版本。设计稿与录音标识另见[筛选报告](pilot-screening.md)。模型卡均标示 Apache-2.0，以下仅作制作来源索引。

| 用途及模型卡 | README SHA-256 |
| --- | --- |
| [Qwen 1.7B VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign/blob/5ecdb67327fd37bb2e042aab12ff7391903235d3/README.md) | `acfaf6c0d433866cb5e2bb73e7915ea3767f5a2e3abca413b485635a2c72b5e6` |
| [Qwen 1.7B Base](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-Base/blob/fd4b254389122332181a7c3db7f27e918eec64e3/README.md) | `621b7e88f1867bc03d817176fc1f7f55f4b5a70654b2a07fdcda1e169efb024b` |
| [VoxCPM2 GGUF 实际量化权重](https://huggingface.co/DennisHuang648/VoxCPM2-GGUF/blob/169f64d8b98bbaab1761e4ca3a83e6af653456cc/README.md) | `da819ef91f34127819d38bf5e32e46d32d691c2fa071c3481c1336df42ab1102` |
| [VoxCPM2 上游模型说明](https://huggingface.co/openbmb/VoxCPM2/blob/32279effe8c19989596f05d353d1447f51d9e915/README.md) | `c18d2ffbfb2f0aec770481c967842aee6c200cde65f6b033efd892a849986fda` |

量化仓库指向上游模型及其条款，没有据此推断精确的转换源提交。上游模型卡的限制部分要求避免冒充、诈骗和虚假信息，并明确标识 AI 合成内容。发布前需核对上游版本、署名、合成标识、音色来源和四种实际使用范围。试验材料来自原创描述，未指定模仿真实人物。试验阶段未放行。首期另经发行人确认用途与该批定稿范围，逐声记录。上表不自动填入 `proof`。预置模型的基准录音只用于本机听评，不纳入可分发参考。

## 构建与独立复验

```sh
cd tools/official-voices
python3 -B -m unittest -v
python3 -B voices.py build "$PRIVATE_INPUT" "$NEW_OUTPUT" pilot 0.1.0-rc.1 0.1.0
python3 -B voices.py check "$NEW_OUTPUT" "$TRUSTED_CATALOG_SHA256"

# 已有可信试验版，备齐 32 声后，在新目录扩充发行
python3 -B voices.py build "$PRIVATE_INPUT" "$FULL_OUTPUT" full 0.1.0 0.1.0 \
  --previous "$OLD_OUTPUT" "$OLD_TRUSTED_SHA256"
python3 -B voices.py check "$FULL_OUTPUT" "$FULL_TRUSTED_SHA256" \
  --previous "$OLD_OUTPUT" "$OLD_TRUSTED_SHA256"
```

最后两个版本参数依次为发行号和最低客户端版本，示例值须按实际版本替换。输出父目录须存在，目标目录须全新。full 必须备齐表中全部 32 项。build 在临时目录构建，通过 check 才移入目标并打印目录 SHA-256。单独复验应从独立可信记录取摘要。内部 check 和外部 check 均使用 TaleChime VoiceLibrary 在临时库执行全部成员联合导入、逐包独立导入及重复导入，要求重试全部 AlreadyPresent。失败退出非零。不要从公开下载内容自身推定可信摘要。

构建、独立复验和匿名回下载时，为每个可信历史版本传入一组 `--previous`。工具先只读复验历史目录、报告与包，再核对本次所有制作单、授权、试听和评审。拒绝复用发行号、同一资产更换位置、参考或逐字稿，以及用新资产 ID 重发旧参考。公开文件只允许约定字段。文本内容、署名与素材授权仍需人工复核。

沿用同一身份、参考、逐字稿、名称、设计来源和包内描述时，构建程序校验并逐字节沿用旧包，同时按本次制作单生成许可、试听和质量报告。只改包外署名可以保留原包。若描述内也有署名，按[1.0.1](edition-1.0.1.md)的方式在临时库更新描述并导出，核对包内差异和旧安装。重新创建相同参考会分配新的创建时间，可能导致指纹相同但资产摘要不同，已安装的库会提示元数据冲突。独立复验会拒绝这类重建。确实改动包内元数据时须复查安装冲突，不覆盖本机选择。改动录音需新身份。保留旧版和可信摘要供回退。

### v3 试样重制

从已核验的 WAV 和精确逐字稿重制。包不带旧说明，改名或改说明只更新资产摘要，录音或逐字稿变化会产生新的参考指纹。用空的 `voices-v3` 库做单声、整组及重复导入，核对逐字稿、录音字节、指纹与摘要。第 3 轮 Qwen VoiceDesign 和 VoxCPM 各四个私有试样已完成这组检查。旧目录原样保留，v2 包不能导入新版。试样仍缺双人盲评与逐声许可凭据。

## catalog.json v1

UTF-8 JSON，按键排序、两空格缩进、保留中文、末尾换行。所有 SHA-256 为小写十六进制。目录和其他 JSON 各限 1 MiB。根目录只放 `catalog.json`、`quality.json` 和 `voices/`。各声文件在 `voices/<group>/` 中按相同 ID 并列存放。[路径规则](../../../tools/official-voices/layout.py)从制作表推导每个文件名，统一使用正斜线。校验从根向下逐层检查，不接受符号链接、错误分组、未声明的文件或目录。

- version 固定整数 1。stage 为 pilot、selected 或 full，release、minClient 为三段版本号，可带预发布后缀。groups 按制作表 ID 末段之前的组名列出有序成员 ID。voices 按制作表或试验名单顺序排列。整组直接选取各成员的单声包。
- 每声包含 id、asset、name、engine、gender、age、pitch、timbre、tags、transcript、previewScript、previewIndex、license、matrix、files。语言在每条矩阵记录的 language 中。fingerprint 和 assetDigest 从 v3 包由 SDK 读回。referenceSha256 覆盖原 WAV，transcriptSha256 覆盖逐字稿 UTF-8 字节。
- files.package 为 `voices/<group>/<id>.voice`（单资产 v3，16 MiB），files.preview 为 `voices/<group>/<id>.wav`（6 MiB），files.license 为 `voices/<group>/<id>.license.json`，须与 license 一致，含公开三字段及 permissions 四项用途。顶层 quality 指向 quality.json，按 id 汇总公开矩阵。每项文件描述均含 path、bytes、sha256。
- matrix 按 engine、model、revision、language、device、use 唯一。自动选角使用 engine 后端 ID、精确型号、宿主完整 text_revision、zh、cpu 或 metal、clone，逐个匹配已验证组合。参考描述由性别、年龄感、音域、音质和标签组成，打包时写入资产。status 为 passed 时公开 means 三项均分和引擎范围，selected 只使用无评分的 tested、failed 或 untested。tested 记录 referenceMs 与 referenceRate，failed 附 reason。评审身份、内部凭据索引和候选设计不导出。

发布前核对仓库归属、逐声许可与历史身份。审核说明和文件规则，发行文件只取自通过复验的输出目录，保持相对路径。对照上版清单移除不再发行的文件。固定 HF Dataset 提交后匿名回下载到空目录再 check，复查后才可更新客户端可信提交与目录摘要。撤回时停止分发问题快照，回退至已核验版本。工具不上传、不切换客户端默认版本。

## 公开目录与权限

[音色 1.0.1](edition-1.0.1.md)沿用 2026-12-20 的[首期中文音色 1.0.0](first-edition.md#公开交付)，署名更新为 TaleTwill。下方两文件清单只记录首次建库，不能用于下载正式音色。

2026-12-19 已获用户外发许可。在 Hugging Face 的网页端建立公开 Dataset [yexiyue/castglean-voices](https://huggingface.co/datasets/yexiyue/castglean-voices)，已验证账号可以写入。现有命令行凭据仍只可写[模型仓库](https://huggingface.co/yexiyue/talechime-resources/tree/main)。两个仓库独立维护，模型权重不进入音色目录。

[仓库说明提交](https://huggingface.co/datasets/yexiyue/castglean-voices/commit/b75f2ce7b059b1dffe3e1f8d22d709d1a5a4cec8)只含以下两个文件。通过[匿名读取函数](../../../tools/official-voices/mirror.py)核对固定提交的身份、可见性和全部路径，下载两份文件后与上传前逐字节比较。另用未登录的 Git 客户端克隆公开仓库，确认全部三次提交只有说明或配置，未包含音频。实际检查 Git 属性时，嵌套的 WAV 和 .voice 使用大文件过滤器，三个类型的 JSON 均保留原始字节。组名、声音方向与数量和[制作表](../../../tools/official-voices/plan.json)一致。

| 仓库文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `README.md` | 2,857 | `75ad8413018fbe51673619e49588a12e6d7df9b0eed8ef68ca83ccca5354699c` |
| `.gitattributes` | 2,621 | `479638b8536791d1249eb2171fb6d85742af4776e8cac61efbb95a02acbc6fbd` |

此提交不含音频、私有制作单、`catalog.json` 或 `quality.json`。对这次提交请求发行目录得到 HTTP 404，工具未创建目标快照。禁止将仓库说明的提交或摘要填入客户端 `RELEASE`。此建库记录仅供追溯。首期以「入选发行」的实测和逐声授权复核为准。

## 匿名回下载与回退

逐声核验许可，独立记录 Dataset 的归属、仓库、40 位发行提交和构建阶段确认的目录 SHA-256。在 `tools/official-voices` 下运行，不从下载的目录推导信任值。

```bash
python3 -B mirror.py yexiyue/castglean-voices "$COMMIT" "$CATALOG_SHA256" "$EMPTY_DESTINATION" \
  --previous "$OLD_OUTPUT" "$OLD_TRUSTED_SHA256"
python3 -B voices.py check "$EMPTY_DESTINATION" "$CATALOG_SHA256"
```

首次发布省略 `--previous`，有历史时逐个传入。目标目录必须尚不存在。工具只通过 HTTPS 匿名 GET 读取固定提交及允许域名上的跳转，先校验目录，再按同一提交核对 Dataset 的身份、公开状态和全部文件名。仓库根可另有 `README.md` 和 `.gitattributes`。入选发行还须提供根 `LICENSE`，内容为逐声条款的 UTF-8 原文与一个 LF。除此之外，文件集合必须与发行目录完全一致。发现遗留旧包、漏项或重复路径时，不读取任何成员。核对通过后只按制作表路径下载发行内容到临时目录，逐项检查大小及摘要。逐包、整组和重试导入均通过后才移入目标目录。错误时保留先前快照。需要回退时用上一组可信提交及摘要另行回读，不依赖可变分支名。每次切换客户端固定版本都需要独立审核。

## 验证边界

自动测试用 32 段合成信号及虚构制作记录构建四声和全量目录，检查身份延续、原包字节、仅改署名、复用时缺凭据拒绝、错误历史摘要、完整导入及新版本损坏后重新读取旧版。匿名复验在本机回环服务替代 TLS 连接，完整目录共 98 个发行文件。加上整库清单和一次跳转，共 100 次请求。另测无凭据、越界、损坏、超限与非法跳转。真实四声私有试样已做宿主合成及隔离导入。上述合成信号与早期试样不计入本期实测及发行验收。

用[离线听评工作单](pilot-screening.md#离线听评工作单)核对两位评审的独立记录。制作端按原始题目和素材复算，逐项复听疑点，结果不会自动签发音色或补写授权。

### 制作工具与桌面读取联测

在仓库根目录执行下列命令，显式启用需要 Rust 宿主的演练。

```bash
cd tools/official-voices
CASTGLEAN_TEST_VOICE_HOST=1 python3 -B -m unittest -v
```

[制作测试](../../../tools/official-voices/test_voices.py)把两个临时目录和各自的目录摘要传给[宿主用例](../../../src-tauri/src/voices/official/tests/rehearsal.rs)。目录仍为 v1。对每个单声包断言 `talechime/voice-bundle/3`，并独立比对参考指纹和资产摘要。先装 4 声，扩至 32 声时只补 28 份。两次都在导入之后、写回执之前释放库实例，再从本机来源恢复映射。回退后只推荐原 4 声，本机仍有 32 声。整个过程只用测试信号，覆盖目录、试听、包、映射和回退，不启用客户端公开版本。

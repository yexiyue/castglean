# 桌面官方音色目录与导入

[官方音色 1.0.1](https://huggingface.co/datasets/yexiyue/castglean-voices)已公开。客户端将 [22 声目录](../../../src-tauri/src/voices/official/catalog.json)与[经独立复验的提交和目录摘要](edition-1.0.1.md)一起编译进应用。未固定公开快照时，目录返回 null，不创建目录或访问网络。试听和下载返回 `official_unpublished`。无效选择或校验失败返回 `official_invalid`，网络或本机读写失败可返回 `official_io`。试听租约沿用工作室错误处理。

## IPC 接入

- `official_voice_catalog()` 返回可空的 `{release, voices}`。每声含 id、name、group、description、terms、attribution、preview_model、models、bytes、installed。分组用制作表的组名，preview_model 取 previewIndex 指向的已通过组合，models 列出至少一个设备符合实测条件的引擎与型号，实际推荐另核对具体设备与修订，bytes 为单声包大小。导入结束、取消或删除后刷新目录。
- `official_voice_preview({id})` 只返回工作室音频租约 ID，沿用原播放与释放流程。
- `official_voice_packages({ids, request, progress})` 接受 1 至 32 个不重复的当前目录 ID。按输入顺序返回 VoiceFileSelection，后续沿用 inspect_voice_packages、冲突选择、import_voice_entries 和 release_voice_selection。制作工具把公开画像写入 v3 的描述，并在独立导入时核对，用户无需逐个补填。每次下载使用独立 UUID。cancel_official_voice_download({request}) 只终止同一请求。取消与响应竞态时客户端释放迟到的选择，不进入检查或导入。任一文件失败时不发布选择，已校验文件可重用。原导入任务支持取消和逐项结果。

## 从本地文件安装

也可以从 [Hugging Face 固定快照](https://huggingface.co/datasets/yexiyue/castglean-voices/tree/a0005566eba44b1deed1b323521903eb746f6ef7/voices)取得单声 `.voice` 文件。在「音色中心 → 导入音色包」多选文件即可。若收到 ZIP，先解压再选择其中的 `.voice` 文件。预览时核对来源和许可，导入完成后可在「我的音色」中查看。

[本地核验](../../../src-tauri/src/voices/official/import.rs)先对照 SDK 检查到的资产，再从获准的来源中找出与当前发行包大小和 SHA-256 一致的文件。宿主将已验字节暂存至同一数据盘，确认后不再读取原路径。仅已导入和确定已存在的条目保留原包，命中有效缓存时避免重复写入。放弃预览、取消或跳过会释放未提交的临时文件。若音色已入库而原包落盘失败，可重新选择原包完成核验。重打包的个人文件不会因相同名称或录音获得官方推荐权限。

## 信任与存储

发布前按[制作与复验](production.md)检查授权、试验范围、许可文件及质量报告。匿名从 HF Dataset 不可变提交回下载全部文件，在干净目录独立复验。通过后将原始 catalog.json 字节通过 include_bytes! 嵌入 Pin，填写审核过的 repo、40 位 commit 和独立取得的 sha256，再启用 RELEASE。禁止使用分支名。客户端检查目录摘要、v1、最低版本、分组、权限、文件名和大小。远端路径必须逐字匹配 `voices/<group>/<id>.<后缀>`，分组取 ID 最后一个连字符以前的部分。下载与缓存分离，本机只保留摘要和文件名。试听上限 6 MiB，单声包 16 MiB。下载限 HTTPS，按声明长度限制响应，校验 SHA-256 后原子写入。包还须经 TaleChime 检查单资产 ID、指纹和资产摘要。

| 位置 | 相对路径 | 复用条件 |
|---|---|---|
| 缓存根 | `official-voices-v1/<试听 SHA-256>/<id>.wav` | 目录仍提供同一文件名、大小与摘要。可清理 |
| 数据根 | `official-voices-v1/<包 SHA-256>/<id>.voice` | 当版目录和 SDK 复验通过。用于跨版本复用及导入中断后的对账 |
| 数据根 | `official-voices-v1/<目录 SHA-256>/<id>.installed.json` | 只用于同一快照，回执 v1 记录 release、id、reference（录音摘要）和 local（实际库 ID） |

正式资产存入 `voices-v3`。读取安装状态时重新核验本机录音和转写。映射缺失时，先用当前目录验证留存的包，按 SDK 导入来源找回冲突后分配的 ID，验证本机内容后原子补写。下载、跳过、取消本身不产生安装回执。1.0.1 调整了署名。对已安装的 1.0.0 音色，宿主额外核对[原包摘要与导入来源](edition-1.0.1.md#已有安装)。

[发行目录](../../../src-tauri/src/voices/official/catalog.rs)只核验固定版本、元数据和可用组合。[安装对账](../../../src-tauri/src/voices/official/installation.rs)负责回执、导入来源和冲突后的实际库 ID。[候选入口](../../../src-tauri/src/voices/casting.rs)按本机录音与逐字稿的指纹检查使用范围。对当前发行的声音，即使再以个人身份导入或开启临时授权，自动配音也要求有安装证据且模型、修订和设备均已审核。用户改动本机名称或说明，不会改变参考指纹。

目录扩充保留旧快照的回执。新目录对同一包重新对账，不继承旧回执、旧许可或旧推荐。未保留包或包有损坏时，仅有旧回执不足以在新目录标为已安装。重新选择后仍走冲突检查和导入器去重。

撤回时先停止远端分发，再随客户端切换到已复验的上一快照或关闭 RELEASE。旧客户端离线时无法即时感知撤回。保留已有声音、绑定与录音。

## 验证边界

隔离测试覆盖目录错误、路径、大小、权限、缓存损坏、撤回 ID、取消、冲突新 ID、回执重建和重启。隔离测试已在 macOS 的 Rust 库测试中通过。[模型资源和音色说明](production.md#公开目录与权限)均已完成真实匿名读取。音色 Dataset 已做整库匿名回下载。[macOS 调试包](../../../docs/desktop-studio/voice-center-validation.md#macos-原生窗口)已实测取消和重试、离线缓存命中与恢复联网。传输中物理断网、进程强制退出与 Windows 同路径操作另行验收。

浏览器夹具覆盖单声和批量请求、网络错误后重试、取消后不启动检查、部分导入失败显示逐项结果与重新读取安装状态。Rust 测试覆盖取消令牌隔离，以及模拟导入后未写回执便丢弃进程内状态，重开库后从来源恢复并重复读取。真实强制退出需单独演练。每个请求拥有独立进度通道，显示当前文件、累计字节和逐包核验。摘要通过的缓存命中也计入已取回字节。

[两端联测](production.md#制作工具与桌面读取联测)已直接读取打包工具写出的目录和文件。4 声扩至 32 声时，宿主复验原 4 份试听和包，额外导入 28 声。切回旧目录仍保留 32 个本机资产，只返回旧目录中 4 个可用身份。另用[冲突回归](../../../src-tauri/src/voices/official/tests.rs)验证同名冲突后按新 ID 导入，用户改说明时保留该 ID 和个人说明。新目录遇到损坏包不写新回执，恢复原包后可重新对账并展示当前署名。

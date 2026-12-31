# 模型下载进度与缓存入口验证

## v0.3.10 发布前检查

桌面宿主锁定 TaleChime `d93e893`，两仓 Cargo.lock 中 hf-hub-multi 0.1.1 的校验和一致。Rust 库 1,012 项通过、44 项忽略，绑定导出、Clippy、rustdoc、TypeScript、前端 lint 和生产构建通过。Vitest 495 项、Playwright 设置与模型 48 项通过，另有一项重测埋点回归验证私有地址不会进入事件、撤销授权不再上报。发行脚本 42 项通过，使用临时密钥验证签名和篡改拒绝。默认桌面宿主和固定版本的 GPU 依赖树不包含 MCP 测试桥。真实平台范围见[发行说明](../../.github/release-notes/v0.3.10.md)。

## 2026-12-31 原生窗口补验

macOS arm64 隔离开发窗口，关闭遥测，冷缓存从模型中心确认 MOSS Nano。真实网络探测官方、.com 和 .net，匿名访问三个权重平台。只断开魔搭连接后，同一任务的 pytorch_model.bin 切至 GitCode，切换前后任务持久化进度均为 33,954,066 字节。点击暂停，两份权重分别保存 74,266,646 和 28,933,089 字节。禁用 GitCode、恢复魔搭并继续后，6 个文件共 323,133,501 字节逐项比对清单大小与 SHA-256 通过，状态已就绪。未证明魔乐在本次传输了有效载荷。确认页按尚未就绪的完整文件预留空间，实际传输会复用有效断点。

限流在独立编译副本中仅替换三个入口常量，使用回环 HTTP 与原生 IPC。固定 .com 收到 429 后仅同源重试，终态 RateLimited。改自动后，官方 503，.net 许可样本通过，最快 .com 下载 429，切换一次至 .net，进度标记 switched，Bandit v2 共 80,780,627 字节 SHA-256 一致，设置仍为自动。切换到 0.1.1 后用 v0.3.10 原生副本再次执行，确认 429 日志只保留次数与状态，换源日志使用内置标识，下载结果相同。未对公网制造限流，未在正式安装包、Windows、Linux 或 NVIDIA 真机复测。


## 2026-12-31 统一下载策略

[本轮变更](../../openspec/changes/unify-download-strategy/tasks.md)以新安装默认自动、有效旧配置固定原主源为基准。以下证据只覆盖开发工作区。

- Rust 库 1,011 项通过，44 项按原标记忽略。新增固定策略不触发自动访问、无合格来源的错误分类，以及同一地址不同策略使旧确认失效的覆盖。前端 495 项单测通过。
- [首启与设置](../../e2e/settings/setup-models.spec.mjs)覆盖不固定推荐结果、显式选择镜像、Beta 手选、仅官方、指定自定义地址的请求范围、跳过目录和策略、已知离线来源不可保存、切换后迟到的结果无效。存储管理还验证了联合提交、放弃、冲突恢复和保存回执丢失。
- [模型详情](../../e2e/settings/model-history.spec.mjs)从限流进入存储管理，保存后退出，回到原模型仍能重试。[朗读设置](../../e2e/settings/speech-settings.spec.mjs)通过模拟进度事件核对平台显示、换源提示和进度连续性。
- Chromium 使用真实 React 页面和测试宿主。43 项回归及 5 项专项复测通过，包含重叠用例。运行时因机器负载较高使用单进程和较长的断言等待时间。核对中文亮色、英文暗色、1024 × 680 与 730 × 600 窄窗。未在本轮运行原生安装包、实际公网 429、整模型跨站传输或推理。下文历史结果不代替新策略验收。

## 2026-12-31 独立下载库接入

初次接入使用 hf-hub-multi 0.1.0，v0.3.10 通过 TaleChime 依赖 [hf-hub-multi 0.1.1](https://crates.io/crates/hf-hub-multi/0.1.1)。[宿主锁文件](../../src-tauri/Cargo.lock)与 SDK 均从注册表解析同一校验和，hf-xet 和 xet-data 均为 1.8.2。[发布 CI](https://github.com/yexiyue/hf-hub-multi/actions/runs/52916010674)在 Linux、Windows、macOS 上验证下载库。macOS ARM64 宿主运行 `cargo test --locked --offline --lib`，1,009 项通过，44 项忽略。SDK 单独运行公网用例，自动选择 GitCode 后复用 Nano 编码器快照。以下原生窗口验收属于切换前的版本，本次未重跑窗口或推理。

## 2026-12-31 三家权重来源与同文件断点

该轮验证固定 [hf-hub 578450c](https://github.com/yexiyue/hf-hub/commit/578450c65e185e6ba28216d02a7a4072ead993c7)。[Windows、Linux、macOS CI](https://github.com/yexiyue/hf-hub/actions/runs/52906493654) 的固定文件与传输测试通过，公网测试单独在 macOS ARM64 运行。下面的 87048ee 记录是前一版的验收。

- **同一权重跨三家平台**。fork 的 `live_three_platform_resume` 禁用主源，每次新建客户端，依次指定魔搭、GitCode、魔乐。Nano 音频编码器从 0、4,194,304、8,388,608 字节恢复，最终 87,922,568 字节通过完整 SHA-256 校验。另有回环测试覆盖断流、错误 200、后续来源续传和检查点失败。SDK 独立开启自动选择，命中魔搭并复用快照。
- **桌面真实下载**。原生开发桥使用独立标识、HOME、缓存并关闭遥测。向导关闭选项后，原确认返回 `PlanChanged`。重新开启，使用官方主源，MOSS Nano 首次计划 323,133,501 字节。魔搭主权重暂停后 v2 断点累计 92,232,404 字节。重启仍开启，首个传输进度为 92,237,614 字节，差额是先前已完成的 5,210 字节配置。任务内看到了魔搭与 GitCode，最终按原清单独立复核全部六份快照的长度和 SHA-256，重新盘点缺失为零，`verify_model` 加载成功。此处按文件自动选择，与上面的强制跨平台测试分开统计。
- **回归**。桌面 Rust 库测试 1,009 项通过、44 项忽略，绑定导出、Clippy、rustdoc 与 TypeScript 通过。向导、存储和朗读设置的 40 项浏览器测试通过。复核 730 × 600 英文暗色向导与中文亮色存储设置，开关和解释均可见。未验证 Windows/Linux 原生窗口、公网限流后的实际运营商切换、所有平台组合的全量下载和推理。

## 2026-12-31 自动推荐与镜像去重

本节替代下方首轮手选策略，使用同一 hf-hub 87048ee 和更新后的桌面宿主。[镜像筛选记录](../knowledge/decisions/download-sources.md)列出本机逐站结果。

- 独立宿主测试检测到 `mirror_net` 入口 HEAD 延迟 669 ms，固定样本 SHA-256 通过，完整探测约 1 秒。固定 Bandit v2 实际为 HTTP，约 1.10 秒出现首个正载荷，21.86 秒完成 80,780,627 字节校验并离线复用。该时长与上一轮 6.51 秒有明显差异，入口延迟不代表下载带宽。
- 限额 MOSS 验证约 2.73 秒在 Tauri Channel 观察到 `model.safetensors` 已接收 25,165,824 字节、正速率和 ETA，随后停止。未完成整套 MOSS 下载。
- macOS 原生隔离窗口打开向导，官方 631 ms、hf-mirror.com 1,086 ms、hf-mirror.net 733 ms，官方获推荐。Net 显示样本已验证，Beta 选择后才探测。手选 Net 并应用，重启后沿用保存值，样本再次验证成功。Alpha 旧地址按自定义保留由浏览器测试覆盖。
- Rust 的 engine 与 setup 共 124 项通过，另外单独运行三个联网用例。Clippy、rustdoc、TypeScript 与 27 项 Chromium 用例通过。受控测试验证 Net 延迟最短时可推荐、样本失败及限流被排除、限流后排除当前镜像、官方优先、官方不可达时选另一镜像、错误类型和本地断点失败限制。本次未对公网主动制造 429，未做正式包实网换源演练。

## 2026-12-31 Xet 与手选镜像复测（首轮）

开发版使用 [hf-hub 87048ee](https://github.com/yexiyue/hf-hub/commit/87048ee4299f7c300f9a737d28f33f97d1c8667f)。macOS ARM64，桌面 hf-xet 1.8.0、SDK 独立测试 1.8.2。每个地址单独建缓存，宿主测试调用真实 `prepare_observed`，固定同一份 Bandit v2 权重。下表时间从准备开始计至观察到对应事件，包含协商与采样延迟。

| 入口 | 实际传输 | 首次正载荷 | 首次正文件覆盖 | 完成校验 | 会话载荷字节 |
| --- | --- | ---: | ---: | ---: | ---: |
| huggingface.co | Xet | 3.46 s | 4.95 s | 7.46 s | 75,679,177 |
| hf-mirror.com | Xet | 5.79 s | 7.87 s | 8.11 s | 75,679,177 |
| hf-mirror.net | HTTP | 1.12 s | 1.12 s | 6.51 s | 80,780,627 |
| alpha.hf-mirror.com | Xet | 3.78 s | 5.73 s | 6.35 s | 75,679,177 |
| beta.hf-mirror.com | Xet | 3.49 s | 5.07 s | 5.89 s | 75,679,177 |

五组均校验 80,780,627 字节，SHA-256 为 `33a0c717281c33d582a6d958da12c7e50aa2a91281f0e8e525784b236bf509fb`，换不可用端点后缺失集合为空。四个 Xet 样本首次观测到接收时，覆盖与可恢复量均为零。SDK 另对官方 MOSS 抽样，2.94 秒接收 174,899 字节时尚无重建，4.77 秒观察到首批 67,093,117 字节重建后按预算停止。Xet 统计为会话报告值，可能压缩并合并重试读数，无法代表网卡流量。详见[镜像筛选](../knowledge/decisions/download-sources.md)。

在相同 revision 额外重跑 MOSS 真实 Tauri Channel。官方 7.03 秒、HF Mirror 8.61 秒收到 `model.safetensors` 相关事件，对应文件接收量为 94,930,307 和 117,397,561 字节，任务逻辑量为 54,676,076 和 67,006,808 字节。两次均有正速率和 ETA，达到测试条件后取消。

### macOS 原生窗口及进程重启

1. 使用启用开发桥的独立应用标识、HOME、Hub 与 Xet 缓存，关闭遥测。向导展开仅原有两个自动来源有探测结果。选中 HF Mirror Net，显示入口可达，应用配置后重启仍选中它。
2. 通过原生 WebView 的真实 IPC，在隔离设置中选择限速的本机回环源。服务只提供已校验的 Bandit 权重和固定许可文件。HEAD 返回 405，GET 校验范围并返回 206。获取准备计划和指纹，开始准备，调用暂停。两段各保存 1,507,328 字节，重启后任务保持暂停，未自动请求权重。
3. 再次确认计划后，前两个请求从 1,507,328 和 5,701,632 开始。20 个范围合计 77,765,971 字节，恰为总长减去 3,014,656 字节。完整摘要通过，任务记录清空。关停回环服务再重启，重新盘点下载量为零。通过移除计划清理该隔离模型后，盘点恢复为缺失 80,780,627 字节。
4. 重启时的确认计划按未就绪文件给出完整大小。实际续传按已同步断点取缺口。以上覆盖原生进程及 IPC，未测试断电、正式安装包、模型推理或真实 429。

宿主 engine / setup 122 项通过，Specta、Clippy、rustdoc、TypeScript、Lingui 严格编译及相关单测通过。54 项 Chromium 测试宿主用例覆盖手选镜像、窄窗口、中英文、亮暗、暂停和载荷提示。Windows、Ubuntu 仅有 [fork 回环 CI](https://github.com/yexiyue/hf-hub/actions/runs/52898069736) 证据，Linux ARM64 容器另验 SDK。Windows SDK 及 Windows、Linux 的桌面窗口尚未验收。

## 2026-12-31 首轮开发版验收（c11c21b）

macOS Apple Silicon，宿主锁定 [hf-hub c11c21b](https://github.com/yexiyue/hf-hub/commit/c11c21b29b80dc33a674ce9633e20f09a134f1fd)，hf-xet 1.8.0。独立 SDK 使用 1.8.2。每组使用临时目录，分离 Hub 与 Xet 缓存。以下时间只对应本机本次线路，不能用于比较镜像带宽。

| 测试 | 官方 | HF Mirror |
| --- | --- | --- |
| SDK 固定 MOSS Realtime 权重，Auto 首次逻辑增长 | Xet 7.69 秒 | Xet 7.31 秒 |
| SDK 同一权重分别选 HTTP / Xet | 1.64 / 5.14 秒 | 1.79 / 8.05 秒 |
| 宿主 MOSS 进度经真实 Tauri Channel，含正速率及 ETA | 5.94 秒 | 6.92 秒 |
| 宿主完整 Bandit v2 文件，首次正覆盖量 | Xet 7.38 秒 | Xet 7.08 秒 |
| Bandit v2 全文件校验及缓存发布 | 7.42 秒 | 7.56 秒 |

MOSS 的 SDK 各组以 40 秒或 8 MiB 逻辑增长为限，宿主 Channel 以 60 秒或权重进度达到 8 MiB 且有正速率和 ETA 为限。均满足进度条件后取消，不代表整个 MOSS 模型完成。乱序流未提供可靠的网络字节，首个重建输出也不能当作网络首字节。触发旧五秒规则时，新界面只撤回估算。

[实测用例](../../src-tauri/src/engine/events.rs)中的 Bandit v2 固定 `rostrumstudios/bandit-v2@45ebc82c605dd67b730a357ff0917cf1add6e2a6`，分别完整验证 80,780,627 字节。每次换不可用回环端点重新盘点，缺失集合为空，空计划执行成功。本节这两个实测用例均标记为 ignored，需要公网。重跑时为每次调用分配新的 TMPDIR、HF_HOME 和 HF_XET_CACHE，指定 TALETWILL_PROBE_ENDPOINT 为官方或 HF Mirror，按测试名运行 `real_download_reaches_channel_with_rate_and_eta` 或 `real_single_file_model_verifies_and_reopens_offline`，附 `-- --ignored --nocapture`。

- 回环用无 Hub 头、有路径前缀的匿名服务传输嵌套文件，校验、Channel 和离线盘点通过。SDK 另验进程取消后按持久化区间恢复、Git 与 LFS 身份、损坏文件拒绝和共享回收。自定义样本覆盖 200、206、405、501、429、超时、超长、网页和跨域，探测不创建模型缓存。
- Rust 引擎和设置测试 122 项、Specta 导出、前端 25 项单测、TypeScript、Lingui 严格编译及 64 项 Chromium 测试宿主回归通过。模型中心、向导、设置及播放准备覆盖窄至 520 像素、中英文、亮暗主题、长文件名截断、过期估计、校验阶段和手动暂停。修改长文件名断言后单独重跑相关用例。
- 真实 Tauri Channel 由宿主测试进程消费，浏览器用测试宿主。未验证本版原生窗口、正式包真实限流换源、三平台重启恢复和实际推理。跨进程正常取消的结果不能证明断电安全。

## 历史验收

2026-11-04，CastGlean 分支 `codex/model-progress-channel`；配套 TaleChime 分支 `codex/download-progress-coalescing`。本次不发布。TaleChime 配套源码提交为 `1002fb8`。

2026-11-05 后续：当前已改为 Auto，优先 Xet、不可用时从有效断点回退 HTTP。下文的 HTTP 专用选择属于早期诊断阶段；最新真实下载、暂停续传和来源见[下载任务设计](download-task-design.md)。

## 行为与边界

进度改用 Tauri IPC Channel；宿主仍保留任务叠加状态和磁盘盘点。每次订阅先接收一致快照，再接收有序更新。任务 ID 隔离重试，序号拒绝迟到更新，终态不能被重新改回下载中。页面离开、手动刷新和 WebView 重载清理旧订阅；断开订阅不会取消下载。

源下载回调只更新 watch 中的最新值，不阻塞网络读取。转发在原下载 future 的生命周期内执行，队列满时保留最新值，成功/失败返回前补发准确字节；失败不冒充完成。宿主按文件高水位聚合，约 100ms 合并一次，EOF 补发后立即发送终态。前端保留浮点百分比，消除大文件整数百分比导致的静止感。该节奏取决于上游实际产生进度，不承诺网络等待期间增长，也不代表提速下载本身。

缓存打开命令没有前端路径参数：读取当前生效缓存配置，用 Tauri opener 在 Finder/文件资源管理器中打开目录。目录不存在则创建；错误在按钮附近展示。浏览器入口禁用，不给前端新增任意目录打开权限。

## 已验证

- CastGlean 宿主 30 项测试、specta 导出通过。新增测试覆盖快照与进度竞争、旧任务/终态迟到消息、历史终态与磁盘盘点、订阅所有权及回收、千条突发合并与 EOF 补发、多文件高水位和 EOF 前的实时更新。
- TaleChime 无模型后端单元 27 项通过，含满队列仍可完成底层操作、失败时只发送真实字节、订阅者消失不取消下载。两个本地 HTTP Hub 集成测试通过，确认下载、修复损坏缓存、落盘和精确完成字节；不用公网或真实模型。
- 两仓相关 Clippy `-D warnings`、fmt 与严格 rustdoc 通过。TypeScript/Vite、Lingui 严格编译通过，中英文新增两条文案，754 条有效文案无缺失。Biome 只保留原有 sidebar cookie 警告。
- macOS 隔离调试包 `com.yexiyue.castglean.model-progress-qa` 的模型中心通过 Channel 显示真实目录；进入设置再返回仍能取得一致目录。
- 实际点击设置中的“打开缓存目录”，Finder 打开 `/Users/yexiyue/.cache/huggingface/hub`，与宿主当前默认共享缓存路径一致。

本次没有主动下载或加载真实模型，也没有独立测量 Windows 真正下载时的端到端延迟；Windows 的进度流畅度和文件资源管理器打开仍待实机确认。既有窗口操作在 Windows 通过的用户反馈，不等同于本次新增进度行为已通过 Windows 验收。

## 真实下载停滞排查与速度显示（2026-11-05）

用户反馈 MOSS Realtime 一直为 0 B 后，针对同一固定权重做了公网对照，未加载模型：

- 文件：`OpenMOSS-Team/MOSS-TTS-Realtime`，revision `75682787d8e2fcc73faca37ba2931453ca9c4022` 的 `model.safetensors`，4,663,931,664 字节；界面的约 11.8 GB 是完整模型资源总量。
- 原始 hf-hub Xet 回调 40 秒一直为零，日志捕获 CDN 的 `tls handshake eof`；真实 `Downloads::ensure` 路径另跑 120 秒仍是零。当时只能确认 hf-hub 对外报告的文件进度没有增长，早于 TaleChime 进度桥和 Channel；不能据此推断没有网络接收。后续实测修正见下节。一次握手 EOF 也不能证明 CDN、代理或本地链路的具体故障原因。
- 同一权重普通 HTTP Range 收到真实 1 MiB；切换标准 HTTP 后，120 秒收到 6,897,331 字节。再次启动从临时文件继续，累计推进到 58,584,757 字节。诊断缓存使用 `/tmp/castglean-hf-http-probe`；未清理用户原有共享缓存或下载残片。
- 增加默认忽略的宿主公网验收 `real_download_reaches_channel_with_rate_and_eta`：通过实际 Registry → prepare_resources → 宿主聚合 → Tauri Channel 序列化，约 7.7 秒通过，捕获 33,558 字节、正数速率及正数 ETA。测试用独立临时目录，60 秒有界，不加载模型。复现：`cargo test --manifest-path src-tauri/Cargo.toml --lib real_download_reaches_channel_with_rate_and_eta -- --ignored --nocapture`。普通测试不联网。

TaleChime 显式选择标准 HTTP 流式下载，继续由 hf-hub 管理共享缓存、文件锁和快照。上游 Rust 1.0.0 没有单文件禁用 Xet 的 API，补丁现以独立 fork 的固定 Git revision 消费，来源与许可证见兄弟库 `docs/knowledge/hf-hub-fork.md`；没有关闭 TLS 验证。HTTP 支持 Range 续传、服务器忽略 Range 时重新写入、响应状态/范围/长度校验，失败不发布缓存或引擎文件。后续分片实现已移除文件级无进度 watchdog，改为 15 秒连接、90 秒在途请求读超时；缓存锁、连接排队和校验等待不按文件字节是否增长判断，避免误判。详见[下载任务设计](download-task-design.md)。

宿主以近期 5 秒字节增量估算速率，至少采样 1 秒；等待响应时间和续传前已有字节不计入速率。旧版在 5 秒无新数据后显示停滞、撤回 ETA（已由上文新规则替代）；恢复时重新估算。列表与详情复用同一组件，显示实际字节、当前文件、速率与约计剩余分钟/小时。微小正进度显示 `<0.1%`。ETA 随链路速度变化，只是估算。

验证：宿主 34 项普通测试及上述公网 Channel 验收；TaleChime 29 项单元测试、3 项本地 HTTP 集成测试（含 Xet 元数据、206 续传、200 忽略 Range、错误范围、短响应、403），以及两仓相关 Clippy、fmt、rustdoc、TypeScript/Vite、Lingui 严格编译。新增 8 条中英文文案。没有重新进行原生窗口截图验收，也没有进行 Windows 新版下载实机验收；公网抽样成功不代表完整模型已下载或加载验证通过。

## Xet 网络接收与镜像复核（2026-11-05）

进一步验证修正了“0 B 意味着完全没收到数据”的判断：默认 Xet 的文件回调持续 120 秒为零时，系统进程网络计数已接收 167,993,439 字节。Xet 分别统计网络 transfer bytes 与重建写入 completed bytes，hf-hub 下载回调只公开后者；默认最小重建请求 256 MB、最小预取 1 GB。诊断进程将重建请求与最小预取改为 1 MB 后，V1 在约 69 秒报告 73 MB 文件进度、V2 在约 87 秒报告 70 MB（均有界取消）。这些是文件重建进度，不能直接用来比较纯网络吞吐。TLS 握手 EOF 曾发生，但不是本次长期 0 进度的唯一解释；没有证据进一步归因到代理、CDN 或某个 TLS 实现。

HF-Mirror 对同一固定权重返回无 ETag 的绝对 308 到 huggingface.co，Xet 授权仍返回同一 CAS，最终数据块仍来自官方 CDN。hf-hub 只处理相对 HEAD 跳转，导致镜像入口提前报 missing ETag；现已补齐无元数据绝对跳转处理，跨 origin 清除凭据，HTTPS 不降级，有次数上限；携带元数据的正常 CDN 跳转保持边界。修正后，镜像默认 Xet 120 秒仍无文件进度，镜像 HTTP 在 16.41 秒收到首批字节、120 秒累计 13,565,412 字节。这证明镜像入口可以下载，但此次仍回到官方链路，不能证明镜像独立分发或有加速收益。

本次保持 HTTP 为应用默认，不改用户端点设置。既有 90 秒无字节增长规则仅用于 HTTP；未来若接回 Xet，必须以真实网络活动判定超时，并分别呈现接收与重建阶段。TaleChime 回归为 29 项单元、5 项本地 HTTP 集成；新增镜像 308、跨 origin 不携带 Authorization、不误发 CDN HEAD。宿主 34 项普通测试与相关检查通过。完整阶段证据与实验参数见兄弟库 `docs/records/downloads/xet-mirror-diagnosis-2026-11-05.md`。

## 暂停、恢复与分片并发

后续已补齐暂停/继续、重启后恢复为已暂停，以及每文件默认 2 路、跨模型共享最多 4 路的 HTTP 分片传输。原整个文件的 90 秒进度计时改为在途请求读超时；队列等待和最终校验不会被误判。用户操作、断点完整性、模块划分与当前验收见[下载任务设计](download-task-design.md)。

## 等待数据误报复核（2026-12-31）

同日复核修正了最初的归因。应用锁定的 fork 在共享缓存路径使用 Xet 乱序流，未发网络聚合事件。30/90 秒等待重建片段，不能据此断定网络空闲。宿主逻辑进度 5 秒不增长可能误报，完整下载量有前端完成态保护。见[调用链与证据边界](../knowledge/lessons/download-progress-stall.md)及[架构规划](../knowledge/plans/model-download-architecture.md)。初次仅走查源码，后续真实抽样和修复见本文开头。

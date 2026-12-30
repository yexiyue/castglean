# PostHog 音色克隆与声音创作

第 4 版[音色克隆与声音创作](https://us.posthog.com/project/844644/dashboard/2564640)已上线。目标项目 CastGlean（844644）。保留[原产品看板](https://us.posthog.com/project/844644/dashboard/2558194)和[收听看板](https://us.posthog.com/project/844644/dashboard/2562172)，克隆使用独立看板。以下记录第 4 版事件与验收契约。

**v0.3.9 更新**　以[当前事件与图表](../../../docs/posthog-release.md)为准。小窗采集取代旧麦克风 voice_recording 系列，按批次交接。转写结果由宿主发送，按实际模型拆分，空文本独立计数。新版批次不沿用旧单段草稿结束统计。

## 依据与问题

2026-12-27 10:02（北京时间）只读查询近 30 天，实际事件集中在 12 月 25 至 27 日。按 distinct_id 去重，页面访问 9 个安装，音色中心 3 个，创建页 0 个，voice_created 0 次，宿主启动 5 个安装，只有 1 个安装上报新版页面协议。未能可靠排除历史内部流量。这组数据只说明观测不足，无法判断需求或流失原因。原音色漏斗要求先导入再盲听，保留其原用途。

首版先看用户是否进入克隆、能否完成创建、试听后是否保存，以及新声音是否真的用于听书。样本不足时先核对事件覆盖。需要解释变化时再按首启、素材、质量和模型分组排查。

## 首版看板（版本 4）

[看板定义](dashboard.mjs)与[线上登记表](dashboard-registry.json)对应，默认生成下列四个独立查询，每张图按上海日期展示成熟安装数、未满窗口数、转化安装数和比率。统计近 30 天，按匿名安装去重，限定 analytics_schema=2、clone_schema=1。窗口含起点、不含终点。分母为零时比率为空。跨日汇总用转化安装数之和除以成熟安装数之和。

| 图表 | 分母起点 | 成功条件 |
| --- | --- | --- |
| L1 克隆入口使用率 | 窗口内首次进入创建音色，设计或克隆 | 24 小时内触发克隆方式选择，包括直接进入克隆页 |
| L2 克隆创建成功率 | 窗口内首次进入克隆页 | 24 小时内宿主确认克隆入库，含直接保存和试听后保存 |
| L3 试听后保存率 | 窗口内首次实际播放克隆试听 | 24 小时内宿主确认克隆入库且 save_path=previewed |
| L4 保存后七日内正文收听满五分钟的比例 | 首次受观测的克隆入库在报告期内且已满 168 小时 | 168 小时内宿主上报本期新建克隆音色合计收听满 300 秒的正文里程碑，scope=any |

L1 至 L3 分别取各自的首次事件，不要求依次完成。创建页激活时会发送 voice_creation_method_selected，直达也计入。L2 衡量进入后的成功率。L3 排除仅生成、只听原声和直接保存。匿名事件不带草稿标识，同一安装在窗口内操作多条录音时不能据此判断同一草稿的转化。L4 只认宿主核验后的有效播放，统计重开时截断原窗口，重开标志分列。

### 线上核验（2026-12-27）

按本次明确的正式项目部署指令，先核对项目、名称、现有看板和归属，做输入校验和只读查询，再仅新建专用看板和四个分析项。没有更新其他分析项、写入测试事件或改动历史数据。没有可用的独立验证项目，隔离项目重复写入和回退演练仍待验。

| 键 | 线上分析项 | tile ID |
| --- | --- | --- |
| L1 | [克隆入口使用率](https://us.posthog.com/project/844644/insights/9gS9NhC0) | 18318071 |
| L2 | [克隆创建成功率](https://us.posthog.com/project/844644/insights/7KpP3q37) | 18318072 |
| L3 | [试听后保存率](https://us.posthog.com/project/844644/insights/cIKcQsQp) | 18318073 |
| L4 | [七日有效收听](https://us.posthog.com/project/844644/insights/KHGm6O8w) | 18318074 |

已回读名称、描述、专属关联、所有权标签、百分比格式与查询全文。将回读配置按登记表归一化后重新生成计划，差异为空。四项 force_blocking 刷新均返回非缓存空结果，未报告错误。独立查询按事件、来源、渠道和版本汇总近 30 天的新协议事件，也没有样本。没有可报告的比率。发行版事件到达、内部流量排除与成熟队列的数值核对待验。后续使用登记表核对存量，首次预检遇到已存在资源会按设计拒绝重复创建。

## 事件协议

沿用匿名安装 distinct_id、平台、版本、渠道、analytics_schema，新增有限版本 clone_schema=1。时间按事件发生时刻归一至 UTC，日历分组用 Asia/Shanghai。前端负责实际展示、主动操作与媒体播放，宿主负责权限结果、素材处理、任务、保存与绑定回执。生产事件仅在使用分析开启时发送。既有通用事件保留原字段，新字段用可选枚举，旧记录缺失保持未知。作用域是本次克隆流程，文字设计、导入音色包和官方音色不得算作新克隆。

下表中「/」分隔枚举，字段仅在适用时出现。入口 entry 为 setup/library/project/model_center/other，素材 source_kind 为 mic/file（source 保留给宿主或前端来源），目标 target 为 narrator/character。outcome 为 success/failed/cancelled，reason 使用固定分类 permission/device/silent/format/limit/unavailable/incompatible/timeout/conflict/storage/interrupted/other。模型取目录短码白名单和实际 device，耗时 elapsed_ms 有界，不上传系统异常或自定义模型名。时长档为不足 3 秒、3 至不足 10 秒、10 至不足 30 秒、30 至不足 60 秒、至少 60 秒、未知，仅用于分组。

| 事件 | 唯一触发点及关键属性 |
| --- | --- |
| setup_started / setup_skipped | 向导首次进入和主动跳过某步，携带 first_run，跳过附 step 和固定 step_name，不将跳步当作跳过整个向导 |
| setup_voice_options_viewed | 完成页选项真实可见，每次向导首次一次，first_run 区分主动重开 |
| setup_voice_action_selected | 主动选择，action 与下行相同，保留取消和失败差异 |
| setup_completed | 复用，初始化完成持久化后一次，保留 import_first_book/enter_library/finish，增加 create_voice/official_voices，补 first_run |
| setup_voice_destination_viewed | 完成持久化后 30 秒内，相同选项对应的页面或面板首次挂载，携带 action、first_run。授权代次改变后作废 |
| $pageview / voice_creation_method_selected | 复用 route_template 访问；创建页实际激活标签时记 method=clone/design，entry，trigger=default/user/deep_link，重渲染不计 |
| voice_clone_source_selected | 选择来源，entry、source_kind，未选文件不算导入 |
| voice_recording_permission_result | 每次权限确认，status=granted/denied/restricted/unavailable，含已授权 |
| voice_recording_started / voice_recording_restarted | 收到有效采集帧后记录开始；用户主动重录另记意图，重录次数只看后者，script=natural/narration/dialogue/emotion/custom |
| voice_recording_completed | 每次录音终态，outcome、reason、duration_bucket，中断与正常结束分开 |
| voice_reference_import_result | 每个文件一次，format=wav/mp3/m4a/aac/flac/ogg/other、outcome、reason、duration_bucket |
| voice_reference_trimmed | 提交选区时，method=manual/silence/recommended，时长档；拖动不发 |
| voice_reference_quality_checked | 当前版本完成检测，quality=good/review/retake/unknown，按有限布尔字段记录静音、削波、音量、噪声及检测可用性，音乐和多人为后续处理预留，未检测时保持未知 |
| voice_reference_processing_result | 每个操作终态，operation=trim/dc/normalize/denoise/music/vocal/speaker，action=preview/apply/undo，outcome、reason、elapsed_ms |
| voice_reference_transcription_result | 本地识别终态，outcome、reason、mismatch=yes/no/unknown |
| voice_reference_ready | 某版素材首次确认，source_kind、quality、text_source=manual/script/asr、edited、recommended_offered、recommended_accepted、processed |
| voice_clone_preview_requested | 用户提交后按每个模型尝试一次，source_kind、model、device、text_kind=same/narration/dialogue/emotion/custom、retry |
| voice_clone_preview_completed / voice_clone_preview_failed | 每尝试互斥终态，model、device、elapsed_ms，失败含 reason 和 outcome，取消单列不算模型故障 |
| voice_clone_preview_played | 合成媒体实际开播，每结果首次一次，model、device、source_kind、first_attempt、首次有效请求至首播耗时，原声不计 |
| voice_clone_comparison_used / voice_clone_model_changed | 实际切换对照或改选模型，comparison=original/models/blind，或 from_model、to_model，推荐初始化不计改选 |
| voice_clone_feedback_submitted | 自愿提交，model、rating=up/down、reason=similar/natural/listenable/expressive/dissimilar/noise/unnatural/pace/pronunciation/emotion/unstable/slow/other，可省略原因；同稿选优另记 preferred_model 与 compared_model |
| voice_created | 复用 kind=clone、backend=imported，新增 entry、source_kind、save_path=direct/previewed、first_in_cohort、first_attempt_accepted、quality、selected_model、processed、重录及重试次数档。正式首次发布一次，原声播放及仅生成未播放归 direct |
| voice_reference_added / voice_reference_replaced | 现有音色新增或替换版本提交成功，reference_count_bucket=1/2/3_5/6_plus、emotion_mapped，不重发创建 |
| voice_clone_applied | 手动绑定或主动采纳选角建议持久化成功，target、route_confirmed、entry，拒绝、冲突和重放不计 |
| voice_clone_synthesis_completed | 首个真实正文单元已提交，target、model、device，缓存复用不算新生成，常规性能继续看 synthesis_completed |
| voice_clone_listening_started / voice_clone_listening_milestone / voice_clone_reused | 本地确认的首次有效播放、累计有效 5 分钟、再次有效收听。属性 scope=first/any、target、day_bucket=d0/d1_6/later、reuse=chapter/book/return_day。每个范围和里程碑只发一次 |
| voice_clone_attribution_checked | 有克隆候选的正文播放，本地每次连续播放首个判断，coverage=matched/other/unknown，无法定位分段时标未知，不记录播放位置 |

同一素材编辑会产生多个尝试。另记录 voice_clone_attempt_ended，在同一草稿确认保存、显式放弃或被替换时一次，带 source_kind、last_stage、outcome、reason、processed、reverted、preview_played、asr_edited、retry_bucket=0/1/2/3_plus。麦克风草稿另记 rerecord_bucket（分档相同）。从本次连续录音的第一段开始，每次成功保留替换录音加一，移除、改用文件、建候选或授权代次变化后重置。未保留的重录不增加此档，采集流重启另计。未走到终态的崩溃不推断为放弃。处理后保存率等同一草稿问题用这组本地汇总，不拿跨草稿的安装序列作证。

## 分母、归因与窗口

- 首版以 L4 衡量有效使用。诊断时另外核对首次受观测创建的个人克隆音色七日正文开播率。每个开启统计的安装在新协议下首个成功发布为 t0，标记 first_in_cohort=true。按安装取首次合格 t0，分母为选定创建日期内已满 168 小时的不同安装，分子为其中在 [t0,t0+168h) 内实际听到该音色正文且 scope=first 的安装。相同分母看 300 秒达标率。首版采用 scope=any，合计同一窗口内首个和后续新建音色的有效正文时长，排除 t0 前资产。两列不可相加。统计重开后只前瞻建组，窗口内多次建组只取首个并在本地标记重开，重开样本单列。安装数不等于自然人数。
- 宿主在本地按生成时固定的资产、参考版本、真实采用单元与媒体时间区间核验。前端回报有效播放跨度，由宿主裁到已归因区间。新建声音实际参与的版本可计，预置替代、旧素材、其他角色、原声、试听、空白、暂停、缓冲、挂起、跳转跨过的时间不计。按真实播放时间累计，倍速不放大墙钟时长。多角色无法确认区间时单列 unknown，不按整章推算。自然重复收听可累加，重复回调不能重复累计。
- 本地跨重启保存有界的队列起点、成员、已计跨度回执、累计秒数和已发标记。七天到期清理明细，保留最小的已建组标记至关闭分析。跨章节、跨书和另一自然日再次收听分别去重。用户撤回后清空本地统计状态，不根据历史内容重建或补报。相邻事件乱序按发生时间和本机确认事实处理，缺失起点的结果只计入覆盖诊断。平台未收到的流量不推断。
- 默认展示近 30 日，漏斗按起点选人，读取到窗口终点，未满窗口单列。按安装计算路径可达性，按文件、生成尝试和已结束草稿计算工程指标。每图保留分子、分母、缺失和取消量。漏斗顺序不等于同一个草稿，优先用保存回执的本地属性作交叉核对。重试次数按档位展示，不用档位推算均值。早期只有少量样本时只展示计数，不做排名、因果或显著性结论。

## 按需诊断清单（版本 3，不部署）

每行是一个稳定图表键。正式环境默认仅纳入支持所需字段的发布版本，排除开发、内部验证和夹具。按版本、平台、渠道筛选，入口、来源、目标、模型与设备仅对具备相应字段的图表分组。兼容协议的普通收听事件按同一批安装关联，不对它们强加 clone_schema。没有相应分母显示暂无数据。

| 键与图表 | 统计方法 | 对应决策 |
| --- | --- | --- |
| A1 首启选择 | 首次完成页曝光安装 → 选择 → 完成 → 实际到达，24 小时，分四个去向与原完成按钮，另列未选择 | 入口能否发现、能否到达 |
| A2 首次听书保护 | 同批曝光后 24 小时导入、7 天任意正文 listening_started 和 listening_milestone 5 分钟各自除以曝光安装；另列首启开始到完成、跳过、首次开播耗时中位数 | 避免新增入口拖慢首次听书，区分仅浏览 |
| F1 功能发现 | /voices → /voices/new → method=clone，24 小时；setup、工程与模型中心直达按各自入口单列 | 区分没发现入口和直达 |
| F2 录音 | mic → granted → started → completed 成功 → ready(mic)，24 小时 | 定位权限、设备、重录及素材问题 |
| F3 导入 | file → import_result 成功 → ready(file)，24 小时，推荐、手选与整段直接确认并列 | 判断格式、限制及选择困难 |
| F4 克隆试听 | ready → requested → completed → played → voice_created(kind=clone, previewed)，24 小时；并列 ready → direct，按真实保存路径去重 | 区分等待、失败、听后未采用和直接保存 |
| F5 实际使用 | 首次创建 → 应用 → 正文生成 → 同音色有效开播 → 另一自然日再听，7 天。每一步由本机补充 first_in_cohort 对应首个音色标志；中间缺失不阻塞独立主指标 | 定位保存到实际使用的障碍 |
| K1 七日价值 | 成熟分母下 first 与 any 开播和 5 分钟达标率、复听、跨书复用，按创建日分组 | 判断声音能否持续用于阅读 |
| Q1 素材质量 | 按来源和时长档展示质量问题次数 / 该检查有效次数，推荐采纳 / 提供推荐，ASR 修正 / 已使用识别，重录档位 | 改进引导与推荐 |
| Q2 处理效果 | 各处理成功、失败、取消及撤销次数；按已结束草稿处理与撤销状态分组看试听播放、保存比例及样本数 | 检查过度处理 |
| M1 模型性能 | 分模型和设备展示请求量、已结束非取消尝试成功率、失败原因、取消量、生成耗时及首播耗时 P50/P95 | 区分等待和资源故障 |
| M2 听感 | 首次试听直接采用 / 有试听的已结束草稿，改选、重试、有效反馈率、理由分布及同稿双方明确偏好次数 | 决定下一轮听评，不用保存率代替相似度 |
| D1 数据质量 | 版本覆盖、前后端交集、缺起点、终态缺失、无法归因占比、成熟和未成熟安装、重复回执 | 先检查观测能力再解释转化 |

A2 分支比较只做描述。发布前后按同平台、同渠道、可比协议和完整周期对照，若需因果结论另行设计实验。有效反馈率按有反馈的已播草稿 / 已播且结束的草稿，需在 attempt_ended 同时记录 feedback_given、first_attempt_accepted、model_changed 和 applied_operations（逐项有限布尔），不按反馈条数替代人数。F5 应用与产出补充 first_in_cohort 布尔，只有本地匹配首个音色且在窗口内才为真。

## 上线与对账

1. 在本机使用固定时钟、匿名合成事件和捕获替身测试。覆盖首次创建甲后只听乙、直接保存、同稿两模型、跳转、重启、同章角色交错、重复回执、关闭采集和 168 小时边界。禁止向正式项目注入测试数据。
2. 在隔离验证环境回放聚合样本。三个成熟安装中甲听首次音色 301 秒、乙只听随后新建音色 20 秒、丙只播放试听，另有一个创建未满一天。预期成熟分母 3、首次开播 1、任一新声开播 2、首次五分钟 1、任一新声五分钟 1、未成熟 1。重复输入不改变结果。
3. 实施时以 hog CLI 只读核对项目、已有看板和字段，再生成图表定义及变更预览。按项目、看板、稳定键留存 ID 与配置版本，重复执行比对后更新自有项，冲突停写。保留旧定义供回退，不提交密钥、事件原文或安装标识。
4. 实际部署后强制刷新每张图，核对时间、版本、过滤、缺数与独立聚合查询，区分查询成功、真实事件到达及七天窗口成熟。记录看板链接、刷新时间、样本量、差异和未验项。无流量时保留待验证状态。

## 多参考编辑的事件边界

在宿主首次成功发布清单后，按是否指定前版发送一次 `voice_reference_added` 或 `voice_reference_replaced`。事件属性只有 `clone_schema=1`、发布后的版本数量档位（含初始录音）和发布时是否存在情绪映射。映射存在不能推断书中启用或实际播放。修改标签、换默认、确认听感、绑定、清理、提交失败及同一回执重试均不重复计入新增。不发送标签、情绪内容、逐字稿、版本指纹、候选或音色标识。候选成功添加到已有音色时，当前草稿按已保存结束一次，后续移除候选不再计为放弃。新增参考不触发 `voice_created`，不建立新的七日收听队列。沿用宿主使用分析开关与本地队列，本轮未向正式项目写入数据。

## 本地查询和核对

在仓库根目录运行以下命令，依次输出首版配置、诊断查询，再运行本地测试。脚本没有写入 PostHog 的入口。

```sh
node openspec/changes/build-voice-cloning-studio/dashboard.mjs
node openspec/changes/build-voice-cloning-studio/dashboard.mjs --diagnostics
node --test openspec/changes/build-voice-cloning-studio/dashboard*.test.mjs
python3 openspec/changes/build-voice-cloning-studio/verify_dashboard.py
```

[诊断配置](dashboard.mjs)保留原版本 3 的 13 组、41 条查询。D1 增加 save_fields，按来源和保存路径检查质量、重试、重录、首次采用及明确偏好。缺失、报告未知及字段组合矛盾的记录单独核对。每图用 measurement 说明单位、分母、窗口、时区和版本，missing 细列缺失信号或未验证事项。每条查询列出 events 与 properties 依赖。前端接入了首启选项、创建标签、来源、录音、导入、片段、基础质量、处理、转写和确认事件。录音和处理事件由界面根据宿主回执产生，采集流成功打开不代表已单独验证系统权限状态。噪声不可测时为 null，禁止算作没有噪声。时长档依次为 lt3、3_10、10_30、30_60、gte60、unknown。推荐的 recommended_accepted 在 ready 时只统计当前保留的选段，在已结束草稿中统计曾经采纳的选段。改动选段边界后再应用按手动处理。宿主对同一候选只在初次保存成功时记录创建，带 source_kind、processed、save_path。只有合成试听实际开播并回执后才归 previewed。创建事件已带 entry、first_in_cohort、cohort_reopened。旧记录缺失保持未知。重开后仅前瞻建组。若原组和新组同时到达，K1 与 F5 只使用首次合格创建，后一次建组截断原组的归因范围。只有重开组可见时单列展示。

[本机七日归因](../../../docs/data-format.md#应用状态中的采集偏好)由 Rust 在成功提交后记录绑定和每个成员的首次新合成。追加版本扩展可匹配的录音集合，不触发再次创建。播放回报只交给本机，核对后发首个有效区间的覆盖分类以及已达成的里程碑。前端不再重复上报绑定。宿主用 UTC 发生时间发出结果，连接异常或队列满可导致缺失。关闭分析后不依据历史回放补发。

前端克隆事件使用[单次发送](../../../src/lib/direct-transport.ts)。沿用匿名安装 ID、source=web_frontend、版本和脱敏路由。渠道读构建时 stable 或 candidate，未指定时按版本判定。平台取宿主窗口已返回的结果，尚未读到时省略。发送前核对使用分析授权、安装身份、联网状态、字段及枚举，直接请求 PostHog 的 `/i/v0/e/`。SDK 拒绝重复收集这些事件。最多 32 个在途请求，5 秒超时，失败、已知断网或超限丢弃，关闭采集立即中止在途请求，不存队列，不补发，不启用会话回放。撤回不能删除已经收到的请求。[浏览器回归](../../../e2e/voices/clone-consent.spec.mjs)以本机拦截验证 503、离线及重新授权，[单测](../../../src/lib/clone-consent.test.ts)另验超时、并发和撤回。

宿主通过当前合成任务对应的媒体租约核对前端开播回执。若缺少同一授权期的草稿信息，入库只报告本次新建与建组，不附带历史来源、处理、试听路径和偏好。宿主在保存成功时接受[受限的页面观察值](../../../src-tauri/src/telemetry/cloning/creation.rs)。quality 取当前候选，retry_bucket 只数主动重试，rerecord_bucket 只适用麦克风。计数分 0、1、2、3_plus，缺失不补零。first_attempt_accepted 必须有开播回执且只尝试一次并听过该次结果。selected_model 只记录试听后明确作出的同稿成对偏好，不能从推荐项推断。音乐和多人检测尚未接入，保持未知。试听终态无逐次关联键，D1 只能展示请求与终态总量差异。

已接入试听请求、互斥终态、实际首播、原声或同稿切换、改选模型、偏好和自愿评价、草稿结束以及应用持久化成功。M1 将取消与非取消终态分列；按模型、设备、事件、结果与原因分组，同组少于 20 条有效耗时只展示样本量，分位数为空。这是本地看板暂定显示门槛。M2 将成对偏好与逐条评价分开，用已结束且播放过的草稿计反馈覆盖。Q1 按实际提供推荐及使用 ASR 的草稿分别计采纳和修正。撤回后旧草稿不补报。

以下仅记录版本 3 的诊断查询。版本 4 的四项线上结果见上方核验记录。

本地测试覆盖成熟与未成熟安装、重复事件、另一个新声音、纯试听、边界时刻、文件失败后重试、直接保存、无数据及既有通用收听事件。SQLite 仅替换时间及聚合函数以运行生成的分组查询，远端用 hog query check 验证全部 41 条 HogQL 的语法与类型，未运行查询。正式环境中的实际聚合、版本及内部流量过滤、看板权限、刷新和真实分母另验。上线前应收紧平台、版本、渠道与内部排除条件，补足 missing 并以正式数据核对。A1 到达只取与首启选项一致的目的地事件，普通页面访问不计。SQLite 分位函数仅用于验证样本门槛和聚合分组，不代表线上近似算法。未部署的图表不提供正式链接。

A1 另列成熟安装中未选择的人数。A2 使用首次启动起点核对到首次跳步、完成、首次正文开播的中位数，分别限制在 24、24、168 小时内，统一在七日窗口成熟后按起始日显示。每项耗时至少 20 个有效样本才显示。F3 按是否编辑及是否提供和接受推荐分组；不能据此把所有编辑推断为手动裁剪。D1 的前后端交集按同一匿名安装是否同时存在 web_frontend 与 rust_host 事件统计，不等同于同一草稿关联成功。

### 变更保护和回退

部署前（2026-12-27 12:56，北京时间）用 hog 只读核对当前项目 844644 及其 5 张看板，既有产品和收听看板的 ID 与名称相符，未出现同名专用看板。凭据仅限当前项目，未查询到可供重复部署的隔离项目。不扩大凭据权限，未改动远端。

[首次安装预检](dashboard-preflight.mjs)只读调用 hog 的 auth status、dashboards-get-all 和 insights-list。可带 --check-queries 逐条执行 query check。遇到项目变化、分页缺失、曾登记的所有权标记、同名看板或同名图表时停止。输出清单只含计数、受保护看板的关联量和拟新增配置，不保存原始返回。现有 50 个分析项中两张受保护看板分别关联 8、14 项。版本 4 只读预检通过 4 条查询检查，拟新增 1 张专用看板和 4 个查询项。默认计划不包含版本 3 的诊断查询。预览不等于已部署，后续更新要使用登记表和真实布局快照。

[本地比对工具](dashboard-plan.mjs)只接收已登记的归属记录及当前清单，生成带原始定义和拟变更定义的差异。测试在内存中模拟首次配置后的回读，第二次比对无操作，并拒绝受保护看板、项目不一致、图表共享、登记不完整、归属冲突与版本倒退。本地工具不调用写入接口。线上状态见本页核验记录。隔离项目重复部署与布局恢复另验。

- 独立项目与看板登记表需保存项目、专用看板 ID、配置版本和每个图表键、系列与 insight ID 的对应关系。拒绝未知键、重复匹配、错误项目、受保护看板、其他所有者或共享图表。首次创建后回读保存的 ID，失败先查再试。
- 每次变更前导出配置及布局并记录差异。未发生差异不更新。隔离环境连续执行两次，要求第二次不创建、不改写。逐图刷新并核对分母后再考虑正式发布。
- 回退时只恢复此次更新的自有定义和布局。新建项若已被其他看板引用或发生并发改动则停止，保留现场。确认独占的新建项先解除本次关联，原产品与收听看板保持原状。不得用清空历史事件代替回退。

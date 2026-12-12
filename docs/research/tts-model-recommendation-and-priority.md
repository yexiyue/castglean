# 本机语音模型推荐：呈现位置与自动选择顺序调研

日期：2026-12-09。背景：变更 [`personalize-tts-routing`](../../openspec/changes/personalize-tts-routing/proposal.md) 在模型中心页顶加了「本机模型推荐」面板，用户复核时觉得放在这页很怪，提出「做成单独页面里的可拖拽排序列表」，并要求先调研再讨论。本记录汇总现状审计、宿主事实、设计规范与产品先例、组件选型和候选方案。

**状态**：调研完成后，用户于同日拍板：推荐的落点为「行内标记 + 设置「朗读」分区」，干预方式为「拖拽或上移下移，可恢复」，范围并入 `personalize-tts-routing` 一次做完；已实现，见[决定记录](../knowledge/decisions/speech-model-order.md)。本记录保留调研过程；现状审计描述的是改动前的界面，依据为 `develop`（`19fbc838`）加当时工作区未提交改动。

## 结论

1. 页顶面板别扭的根源是位置和形态：它是一次性的「首次准备建议」，却常驻在目录页最显眼的位置；模型就绪后没有任何可做的事，还与下方表格里的同一行重复。
2. 「排序列表 + 拖拽」在当前宿主上不是纯界面改动。模型层的推荐是一张静态白名单（只有 Kokoro 与 MOSS Nano 两个组合有发布验证证据），只导出首选与轻量备选两个槽位；用户的赞踩、盲听偏好和实测耗时只影响音色层排序；宿主没有「用户指定的模型顺序」的存储。要做可排序的优先级列表，需要宿主导出完整顺序、持久化手动顺序并让路由采用。
3. 先例不支持「全量拖拽排序的模型列表」作为默认形态：AI 类产品的默认模型由系统指定，用户侧只做置顶、隐藏或按用途指派；可拖拽的优先级列表成熟于纯主观偏好的场景（系统首选语言、Radarr 的质量档位）。
4. 规范支持「可以重排」，但拖拽必须有非拖拽的替代路径；与任务强绑定的选项（规范点名了「重排一组条目」）应放在受影响的界面里，全局且很少改动的偏好才进设置。
5. Refactoring UI 的直接适用项：先想功能再想布局、并非所有元素都同等重要、避免含糊的间距、标签是最后手段、把默认值做好、少画边框。
6. 组件：Base UI 没有排序原语；项目已装的 `motion` 导出 `Reorder`，零新依赖即可做纵向拖拽；shadcn 官方唯一带行拖拽的块 `dashboard-01` 用 dnd-kit；只需上移下移时用行菜单，零依赖且键盘与读屏天然可用。
7. 建议：首次准备建议留在播放栏（就地），模型中心去掉页顶面板、改为推荐行上的标记；新增设置分区「朗读」承载默认朗读模型与自动选择顺序，顺序以系统排序为初始值，拖拽或上移下移可覆盖并可恢复。宿主与界面一并做，用户决定并入当前变更的第 6 组任务。

## 现状审计

依据浏览器夹具截图（`src-tauri/target/ui-audit/shots/rec-*.png`，Chromium 与无头 WebKit）与源码。

| 界面 | 现状 | 问题 |
| --- | --- | --- |
| 模型中心页顶「本机模型推荐」 | 标题、原生下拉「语言未指定」、一行「模型名 已验证可在此设备上合成 Metal · 已就绪」，未就绪时多一个「准备模型」；下方一条细线后紧跟工具栏 | 占据目录页最显眼的位置，却只在首次准备时有事可做；与下方表格的同一行重复；语言下拉看着像列表的筛选，实际只影响这一块；原生下拉与项目 `Select` 不一致；没有模型标识；细线让工具栏读起来像它的附属 |
| 播放栏「准备旁白 · Kokoro」 | 左区写「已验证可在此设备上合成 · CPU」，右区主按钮 | 位置正确（需要的时刻就地出现）；左区文案偏技术 |
| 选角建议「双样本盲听」 | 窄面板里堆了试听、赞踩、原因下拉、采用绑定、投票多组小按钮 | 内容高于面板视口时投票一行落在折叠线以下，要滚动才看得到；「采用绑定」单独折到一行；原生下拉；赞踩是没有图标的文字按钮，语义靠猜。**更正（同日）**：初稿写「投票一行被挤成一个向下箭头按钮」，复核 DOM 后确认那个向下箭头是助手会话的「回到底部」按钮，只是浮在内容上方盖住了投票提示，投票控件本身没有被折叠 |
| 重录待采用面板 | 「试听当前片段 试听重录片段 / 赞 踩 [不指定原因] 采用 / 放弃 返回章节状态」 | 可选的评价夹在试听和必做的决定之间，三类动作没有分组；原生下拉的箭头很重 |

## 宿主现状（代码事实）

- 模型层推荐在 `src-tauri/src/tts_routing/policy.rs` 的 `recommend`：只保留有预置音色且有发布验证证据的模型（`evidence_for` 是写死的白名单：`kokoro/1.1-zh-g2pw` 的指定版本，`moss/nano-candle` 的指定提交仅中文 CPU），按「当前旁白所用 > 已就绪 > 轻量」排序，没有分数；返回 `primary`、`lighter` 与 `blockers`，不返回完整候选列表。
- 自动选择默认旁白和未绑定角色在 `src-tauri/src/voice_binding/presets.rs` 的 `ranked_presets`：只收已就绪且有预置音色的模型，排序键是质量档位（来自 `tts_feedback` 的赞踩、盲听与采用）和实测耗时（`tts_timing`，即时收听看起播、后台制作看 RTF）。本地反馈只在这一层起作用。
- 没有用户手动指定模型顺序的持久化；`tts_routing::SCHEMA` 的四张表只存评分、耗时、盲听与选票。事件 `tts-preferences-changed` 在评分、盲听投票与采用后发出。
- 前端消费点三处：模型中心面板、播放栏 `usePrepareNarrator`、默认旁白音色 `useDefaultNarrator`。设置页现有分区为通用、服务连接、存储位置、语言、快捷键、关于，没有朗读相关分区。

## 设计规范依据

| 来源 | 原文 | 对本场景的含义 |
| --- | --- | --- |
| Apple HIG · Settings | "Aim to provide default settings that give the best experience to the largest number of people." "Minimize the number of settings you offer." | 默认自动选择已经存在，页面应呈现默认值而不是要求用户排序 |
| Apple HIG · Settings | "When possible, prefer letting people modify task-specific options without going to your settings area." "For example, if people can adjust things like showing or hiding parts of the current view, reordering a collection of items, or filtering a list, make these options available in the screens they affect, where they're discoverable and convenient." | 重排一组条目这类与任务强绑定的选项应靠近受影响的界面；首次准备建议属于此类，留在播放栏。跨工程且很少改动的顺序才适合放设置，并从受影响的界面留入口 |
| Apple HIG · Lists and tables | "People appreciate being able to reorder a list, even if they can't add or remove items." | 可重排本身是受欢迎的能力 |
| Apple HIG · Drag and drop | "Offer alternative ways to accomplish drag-and-drop actions." | 拖拽之外必须有菜单或按钮路径 |
| NN/g · Drag–and–Drop: How to Design for Ease of Use | 拖放的可发现性差，手柄图标没有通用惯例；键盘路径是聚焦后空格抓取；长距离拖动低效，应配替代手段 | 列表短（十余行以内）适合拖拽；上移下移菜单作为第二通道 |
| Material 3 · Lists | 只有 "Order list items in logical ways"，没有重排或手柄的规定 | 不能引用 M3 为拖拽排序列表背书 |

Apple 的引文取自 HIG 页面的数据源（`developer.apple.com/tutorials/data/design/human-interface-guidelines/*.json`），页面正文为脚本渲染。

## 产品先例

| 产品 | 做法 | 启示 |
| --- | --- | --- |
| VS Code 语言模型选择器 | 系统排序；"Pin models to keep them in a fixed position at the top of the model picker." "Pinned models appear in a dedicated Pinned section and don't shift around as you use other models." 可按功能各设默认；Auto 模式 "Automatically selects a single model per request based on task complexity and availability." | 默认交给系统，用户用置顶和按用途指派做少量覆盖，不做全量手排 |
| OpenAI 模型文档 | 系统分层列出，一句话指定起点 | 默认值用一句话讲清楚 |
| Continue.dev | 按用途（对话、编辑、自动补全）各给推荐模型 | 上下文即过滤条件，不做扁平排名 |
| Ollama、LM Studio | 系统排序（热度、最近添加），不设推荐区 | 目录页保持纯目录 |
| Radarr 质量档位 | 用户可调顺序，"Qualities higher in the list are more preferred even if not checked" | 主观偏好的优先级列表用可调顺序是成熟做法 |
| Windows 首选语言、Chrome 语言列表 | 前者拖到顶部，后者只用菜单 "More actions → Move down" | 同一需求可以只用菜单，不必拖拽 |

## Refactoring UI 的适用原则

章节与原则名取自[官网目录](https://www.refactoringui.com/)。

| 原则 | 对本场景的适用 |
| --- | --- |
| Start with a feature, not a layout | 先回答「谁在什么时候需要它」：缺模型时在播放栏给一个建议；想干预自动选择时在设置里给顺序。页顶面板是先有了「一块区域」再往里放内容 |
| Not all elements are equal | 目录页的主角是模型列表；一次性建议不应占据第一视觉层级 |
| Avoid ambiguous spacing | 面板与工具栏之间的细线造成归属含糊 |
| Labels are a last resort | 「本机模型推荐」这个标题是在替一块无法自我说明的区域做解释 |
| Supercharge the defaults | 宿主已经会自动选；界面把默认值讲清楚，比让用户维护顺序更省力 |
| Don't overlook empty states | 一个模型都没准备时，目录页应直接指向推荐先准备的那一个 |
| Use fewer borders | 排序列表用间距和分隔线表达层级，不给每行包卡片 |
| Don't design too much | 首选与轻量备选之外不臆造排名；没有证据的模型如实标注 |

## 组件选型

项目现无拖放库；已装 `motion` 14.14.0（`motion/react` 导出 `Reorder.Group`、`Reorder.Item`、`Reorder.Board`）。

| 方案 | 键盘与读屏 | 新依赖 | 适用 |
| --- | --- | --- | --- |
| `motion` 的 `Reorder` | 仅指针拖拽，键盘靠行菜单的上移下移补足 | 无 | 十余行的纵向列表，推荐 |
| dnd-kit（`core` 6.3.1 + `sortable` 10.0.0） | 键盘传感器与读屏播报内置 | 约 19 KB | 需要键盘拖拽或跨容器时；shadcn 官方 `dashboard-01` 的行拖拽、diceui 的 Base UI 版 sortable 都用它 |
| Pragmatic Drag and Drop 4.0.0 | 需自行接入 | 无框架依赖 | 虚拟化长列表 |
| 行菜单的上移下移 | 天然可用 | 无 | 不做拖拽时的最轻做法 |

Base UI 没有排序或拖放原语；shadcn 没有独立的 sortable 注册组件。

## 候选方案

| 方案 | 内容 | 宿主改动 | 取舍 |
| --- | --- | --- | --- |
| A · 推荐 | 模型中心去掉页顶面板，推荐行加「推荐先准备」标记；设置新增「朗读」分区：一句话说明当前默认，下面是自动选择顺序列表，拖拽或上移下移可覆盖，可恢复自动顺序；播放栏的首次准备流程不变 | 导出完整顺序与理由、持久化手动顺序、路由采用、变更事件 | 控制力与透明度都有；顺序以系统排序起步，用户只在想干预时动手 |
| B · 只读排序加置顶 | 同 A 的落点，但列表只读，每行可置顶 | 持久化置顶列表 | 更简单，但多个置顶之间还需要排序规则，且不做拖拽与用户的设想有距离 |
| C · 单一默认模型 | 设置里一个下拉：自动或指定某个模型 | 持久化一个选择 | 最省事；覆盖不了「首选不可用时用哪个」的回退链 |
| D · 仅就地 | 模型中心只做行内标记，不设独立页面 | 无 | 最克制；用户无法干预自动选择，只能逐本书指定音色 |

## 建议

采用 A，分两步实施。界面整理（去面板、行内标记、盲听与评价控件重排、原生下拉换成官方 `Select`）不依赖宿主，现在就可以做；自动选择顺序涉及宿主持久化与路由规则，另立 OpenSpec 变更，修改 `tts-personalization` 与 `native-model-preparation` 两个能力。

用户拍板：落点取 A（行内标记 + 设置分区，不另做标签页）；干预方式取可拖拽的顺序并带行菜单的上移、下移、置顶，可恢复自动顺序；实施范围并入当前变更，不另立变更。实现后的规则见 [DESIGN.md 的「朗读设置与模型推荐」](../../DESIGN.md#朗读设置与模型推荐)。

## 未核对

- macOS 系统设置里首选语言的拖拽排序：帮助页未打开，未核对。
- ElevenLabs 模型选择器：文档需登录，未核对。
- dnd-kit 新代 `@dnd-kit/react` 仍在 beta，未评估。

## 来源

- [Apple HIG · Settings](https://developer.apple.com/design/human-interface-guidelines/settings) · [Lists and tables](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables) · [Drag and drop](https://developer.apple.com/design/human-interface-guidelines/drag-and-drop)
- [NN/g · Drag–and–Drop: How to Design for Ease of Use](https://www.nngroup.com/articles/drag-drop/)
- [Material 3 · Lists](https://m3.material.io/components/lists/guidelines)
- [VS Code · Language models](https://code.visualstudio.com/docs/agent-customization/language-models)
- [Refactoring UI 目录](https://www.refactoringui.com/)
- [Radarr Settings](https://wiki.servarr.com/radarr/settings) · [Chrome 语言设置](https://support.google.com/chrome/answer/173424)
- 本仓库：`src-tauri/src/tts_routing/policy.rs`、`src-tauri/src/voice_binding/presets.rs`、`src/components/models/tts-model-recommendation.tsx`、`src/components/casting/blind-comparison.tsx`、`src/components/voices/tts-rating.tsx`

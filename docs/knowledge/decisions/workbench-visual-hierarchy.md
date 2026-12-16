# 工作台视觉层级与信息密度

2026-11-19。适用于章节制作、检查器、音色和模型等桌面工具界面。以下规则是 CastGlean 对 Adam Wathan 与 Steve Schoger《Refactoring UI》的应用，沿用 Base Nova + Neutral 组件和语义变量。[原书与目录](https://refactoringui.com/) · [中文阅读入口](https://shallowhawk.github.io/refactoring-ui-zh/)

| 场景 | 项目规则 |
| --- | --- |
| 设计起点 | 从一个真实任务走完整流程，先确定用户当前操作和所需信息，再定布局。草稿包含空态、处理中和失败，视觉调整以已有组件和尺寸档位为起点。[从零开始](https://shallowhawk.github.io/refactoring-ui-zh/starting-from-scratch/) |
| 主次与去重 | 每个区域突出当前最重要的动作，同排次要动作降低视觉权重。能从上下文认出的值可直接显示。重复身份只显示区分所需的部分。字段名、键盘焦点和屏幕阅读器名称仍按可访问性要求提供。[层级就是一切](https://shallowhawk.github.io/refactoring-ui-zh/hierarchy-is-everything/) · [作者节选](https://refactoringui.com/previews/labels-are-a-last-resort) |
| 布局与留白 | 同组紧凑，组间留出明显间隔。优先用位置、对齐和留白表达关系。工具栏按控件所需大小布局，正文和列表承担剩余空间。窄窗优先截断辅助标识，保留时间、主要操作和阅读区域。[布局与间距](https://shallowhawk.github.io/refactoring-ui-zh/layout-and-spacing/) |
| 排版与数值 | 使用现有字号与字重建立层级。正文行宽与行高配合检查，长段落左对齐。混合字号的文字按基线对齐。时间使用等宽数字特性并保持可读，表格中的可比较数值右对齐。[文字设计](https://shallowhawk.github.io/refactoring-ui-zh/designing-text/) · [作者节选](https://refactoringui.com/previews/line-height-is-proportional) |
| 色彩与状态 | 从现有前景、弱化前景和破坏性语义变量选色。播放、选中和失败同时用形状、图标或文字传达，验证明暗主题对比度和焦点。[色彩的运用](https://shallowhawk.github.io/refactoring-ui-zh/working-with-color/) |
| 表面与素材 | 常驻区域用平面与简洁分隔。菜单和浮层需要与底层区分时才表达高度。使用原生尺寸的矢量图标，素材按容器裁切，正文使用稳定可读的背景。[营造层次感](https://shallowhawk.github.io/refactoring-ui-zh/creating-depth/) · [图片的运用](https://shallowhawk.github.io/refactoring-ui-zh/working-with-images/) |
| 操作与反馈 | 熟悉的次要动作可用图标，配悬停提示、键盘焦点和可访问名称。空态把下一步放在发生任务的区域。短暂成功由触发控件就地确认并播报；触发控件随对象离开当前视图时，改用顶部短暂提示回执。失败、需确认保存和待恢复等状态持续可见并提供下一步。[收尾打磨](https://shallowhawk.github.io/refactoring-ui-zh/finishing-touches/) |
| 迭代方法 | 比较参考界面时记录它解决的具体任务、显示条件和状态变化。用实际内容、双语、亮暗主题和小窗口验证本项目的取舍。[持续进阶](https://shallowhawk.github.io/refactoring-ui-zh/leveling-up/) |

## 章节工作台的落点

- 模型选择和准备入口放在助手或发起角色分析的位置。阅读区上方省去常驻配置说明。
- 未选中正文片段时，片段属性仅提示「选择正文片段」。选中后显示角色归属和对应音色，分隔线只出现在可见分组之间。旁白片段显示工程旁白音色，绑定由角色中心处理。
- 跨章播放显示章名和时间，书名在工作台顶部查看。时间优先占位，长标题可以截断，完整身份可查看。
- 进度环和计数同排，停止后在原处提供继续，失败时提供重试和片段定位。固定高度的轨道只显示时间刻度、胶囊及停顿边界。定位与片段播放直接通过胶囊触发，撤销放在停顿编辑器内。导出成功在导出按钮就地确认并向辅助技术播报。导出失败仍显示可处理的错误。
- 2026-11-20，片段轨道服务于定位和试听。短章自动适配，长章保留可点击的胶囊宽度并横向滚动。生成期间固定槽位，非等比轨道只在已知边界标真实时间。适配整条时间线的交互参考 [Final Cut Pro](https://support.apple.com/en-mt/guide/final-cut-pro/ver4e2edcc/mac) 和 [Audacity](https://manual.audacityteam.org/man/zooming.html)，宽度限幅与边界标记由本项目采用。
- 2026-11-21，底栏通过尺寸和字重突出播放、当前时间与生成进度，章节名等上下文收敛为辅助信息。空态入口已经打开音频设置时，省去同目的地的图标。生成计划为每段预留 128 px，当前执行段可同时显示图标和状态文字，进度更新不改宽度。较窄的完成片段优先露出真实波形，角色名仍可悬停或由辅助技术读取。
- 2026-12-01，为章名和生成进度留出空间，目录、正文和右侧面板共用底栏，最左侧导航独占全高。片段轨道默认收起，沿播放栏上缘的细进度条用于章内定位。中央的上一章、播放／暂停、下一章按播放中的章节操作，正文保持当前阅读位置，参见[章节工作台规格](../../../openspec/changes/refine-chapter-audio-workbench/specs/chapter-production-workspace/spec.md#requirement-常驻播放栏和单一播放会话)。展开时正文和助手对话区共用剩余高度，输入框保留在轨道上方。

- 角色中心使用与章节目录一致的 48 px 标题区和列表节奏，名称与音色状态共用文字起始线。角色中心沿用工作台全宽底栏，窄窗中目录与详情上下排列。见[章节工作台规格](../../../openspec/changes/refine-chapter-audio-workbench/specs/chapter-production-workspace/spec.md)。
- 角色详情的内容栏左对齐并限制宽度。配音页先呈现音色及绑定状态。音色下拉按标签、内边距与箭头收宽，搜索列表独立放宽并约束在可用空间内。选中候选后突出绑定，已有音色时突出试听。设计新音色紧靠下拉，选角建议通过分区标题展开，声音画像在下方。
- 2026-12-07，配音性别是收窄下拉加来源说明的设置项，放在「音色」分区内音色下拉之后，沿用设置页的左右排布（`Field orientation="responsive"`：标签与说明在左，下拉贴右缘），不单独成分区，也不手写标签。带可见标签的表单控件，可访问名称带上对象名（「阿岚 的配音性别」），与同页声音画像输入框一致。`Field` 放进纵向 flex 容器会被拉伸到整栏宽，`w-auto` 不起作用；要收窄就用左右排布，或像导入页的设置行那样放进横向行。
- 试听状态和结果跟随发起它的音色与配音对象。角色目录负责搜索和切换，任务反馈出现在右侧配音操作下方。音色库详情按当前声音显示结果，设计资源任务在对应引擎详情内处理。
- 2026-11-22，底栏空间优先留给播放、当前章制作动作和任务状态。生成前检查与本章设置使用居中弹窗，声线确认留在检查项内，定位原文时关闭弹窗并保留原入口。右侧固定提供助手和片段属性，普通选段不打断正在看的助手。见 [章节工作台规格](../../../openspec/changes/refine-chapter-audio-workbench/specs/chapter-production-workspace/spec.md)。

- 正文浮条把片段身份与操作放在同一排。角色名或行号是主信息，类型和归属状态弱化。细分隔线区分信息和动作，操作沿用统一尺寸的图标按钮，并提供悬停提示、键盘焦点与无障碍名称。
- 2026-11-29，片段属性用主色实底突出「从这里播放」，重录采用描边。已生成的音频胶囊按配音对象复用正文角色色，旁白沿用中性底，生成进度与失败仍有文字和图标。胶囊悬停保持语义色，选中加深底色，键盘焦点显示轮廓。播放和暂停分别显示独立图标，提示说明定位及可用的起播操作。[Refactoring UI 主色](https://refactoringui.com/previews/building-your-color-palette/) · [Ableton 片段颜色](https://www.ableton.com/en/manual/clip-view/#clip-color)
- 需要先搜索再确认的操作用同一入口打开搜索，结果和确认留在触发位置。生成检查的音色修复沿用此方式。当前导入模式贴近文件入口，固定的所属模型用标题区文字表达，列表密度放入视图菜单。见[主流程减负复核](../../ui-ux-audit/README.md#2026-11-22-主流程减负复核)。

- 2026-11-30，播放栏以章名作为播放列表入口。章节标题和当前播放标记便于扫读，行末展示在途批次的制作阶段。书名由工作台顶部承载。全书就绪时汇总一次结果，章节行只显示章名和当前播放标记。进度和切章共用目录顺序，制作参数留在设置与版本详情。参见 [Refactoring UI 关于标签与层级的公开节选](https://refactoringui.com/previews/labels-are-a-last-resort/) 与[连续收听验收](../../../openspec/changes/archive/2026-11-30-continuous-chapter-listening/validation.md)。

- 2026-12-01，常驻播放栏以当前章名和中央播放键为第一层。切章键用次要前景色，制作计数使用等宽数字和较轻字重。列表中正在播放的章节用扬声器图标、字重与浅底共同标识。失败说明占用原时间区，本章的缺口恢复操作优先；邻章的失败原因也可从对应按钮和列表行读取。全局操作反馈浮层将说明和重试按钮分组，以间距区分层级。[Refactoring UI 作者目录](https://refactoringui.com/) · [作者公开节选](https://refactoringui.com/previews/labels-are-a-last-resort/)

- 2026-12-07，播放栏改为左侧只读状态、中间走带、右侧集中操作的三区，替代上面两条里入口和按钮落在左侧的做法：章名只读，播放列表是右侧图标，阻塞在左说明、在右处理，停止、从这里继续和待采用入口都在右区。见[播放栏的状态与操作分区](playback-bar-zones.md)。


## 助手会话的落点

- 2026-11-26，回复、当前阶段与结果使用共同边距，靠近所属消息排列。使用字号、留白和按钮权重区分任务进度、结果与当前动作。未分析的章节突出「分析本章角色」。
- 长表单跟随会话滚动，底部保留输入操作或返回回答。选角返回操作展开原任务并聚焦首个可操作的试听选项。折叠和结果操作复用 assistant-ui 与 Base UI 的现有组件。回复操作栏保留实际占位，避免透明区域截获下方审批按钮的点击。浏览器用固定宿主数据核对中英、亮暗和 380 × 600 窄窗。见[助手界面层级](../../../openspec/changes/archive/2026-12-07-refine-assistant-hierarchy/design.md)。

- 2026-11-27，助手任务、分章结果和选角审批取消外层卡面，分隔线只用在并列候选和需明确分组的位置。接入 assistant-ui 的用量、错误和活动展示，模型与历史用统一可搜索列表，审批按钮与领域字段就地显示。[组件复用设计](../../../openspec/changes/archive/2026-12-07-refine-assistant-hierarchy/design.md)

- 后续助手复核明确了卡片的用途。需要独立完成审阅或确认的结果与表单使用一层低对比表面，标题、状态与主操作在组内紧邻。常规回复、工具进度与次要操作使用原会话底色。2026-12-15 [选角试听交互](../../../openspec/changes/streamline-assistant-auditions/design.md)替代了选中后自动展开编辑器的做法。勾选只决定生成范围，文字通过独立按钮修改。[助手视觉优先级](../../../openspec/changes/archive/2026-12-07-refine-assistant-hierarchy/design.md)

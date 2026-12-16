---
name: CastGlean
description: 有声书制作工作台的官方组件基线
---

## 视觉基线

2026-11-18 恢复 **shadcn Base Nova + Neutral** 和 **assistant-ui Base UI** 默认样式。颜色、圆角与字体以 [主题入口](src/index.css) 的官方配置为准。项目新增的视觉规范由后续迭代逐项制定。

2026-12-02 起，界面操作和状态图标采用 IconMCP 线框图形。图标使用 16 单位画布，默认线宽为 1.35 单位，线帽和转角均为圆形。图标继承控件文字颜色，跨主题按同一套语义取色。尺寸由控件控制，纯图标导航和按钮通过提示与可访问名称标明动作。[图标模块](src/components/icons.tsx)

应用级与工程内的纯图标侧栏使用线框／实心变体表达当前页。首页入口使用 IconMCP 的房屋图标。当前页用同形实心图标、完整前景色和中性强调底，并标记 `aria-current="page"`。悬停与按下通过底色反馈，图标位置固定，键盘焦点有独立描边。分段选择用持续的按下态，播放与展开控件按实际状态更新图形。[共用侧栏导航项](src/components/app-header-actions.tsx) · [图标导航决定](docs/knowledge/decisions/icon-navigation-rails.md)

侧栏图标在原位淡换 150 毫秒，开启减少动态效果时立即切换。表格／卡片视图、试听赞踩和子任务追问按钮使用固定线框图标，以底色表示按下。助手与检查器页签使用固定线框图标，当前页签下方显示下划线。

普通操作按钮使用 Animate UI 的原地按压，按住缩到 97%，松开恢复。试听、整行点击区等位置敏感的操作保持原尺寸。导航及浮层触发按钮使用底色反馈，保持位置与弹层锚点稳定。分段按钮、通知 Toast 和会话折叠由 Animate UI 驱动，移除同一元素上重复的入退场规则。[共享按钮](src/components/ui/button.tsx) · [官方视觉基线](docs/knowledge/decisions/default-ui-baseline.md)

AI 助手入口和欢迎态共用带星芒的对话框。章节分析用文档扫描，选区归属建议用带星芒的批注，音色设计用带星芒的扬声器，推荐绑定用带声波的人像。分章、规则比较和会话分叉各用文件拆分、文件差异和对话分支图形。[助手快捷任务](src/components/projects/imported-workspace.tsx) · [工具图标](src/components/assistant-ui/tools/tool-presentation.ts)

工作台顶部的目录与右侧面板使用镜像图标。面板展开时，箭头指向要收起的边缘；面板收起时，箭头指向要打开的方向。箭头随状态在 160 毫秒内转向，目录分组和音频轨道的箭头随展开状态旋转。系统开启减少动态效果时立即切换方向，并暂停助手工具状态图标的旋转。[面板图标](src/components/projects/panel-toggle-icon.tsx)

工作台继续使用紧凑导航、独立滚动区和可调整的分栏。品牌标识与正式图像沿用 [品牌资产](docs/brand.md)。错误、状态和交互须有可读文本或无障碍名称。原文选择与字节坐标遵循 [工程约定](docs/engineering.md)。

## 工程助手侧栏

正文、用户气泡和结果卡使用 14 px 档位，一级与二级 Markdown 标题为 16 px。正文与步骤按宿主记录的时间顺序交错。每次思考开启一组，后续相邻工具归入该组；没有思考事件的工具按实际顺序成组。多步摘要列出操作及次数，展开后所有步骤沿缩进引导线铺开，随会话滚动。每个工具的参数与结果可独立展开，长详情在该条目内滚动。最新执行中的调用在收起的组标题或展开的工具行显示文字扫光。首段内容前可显示准备提示。成功结束后，最后的总结和结果卡保持可见，先前的说明与步骤可从总结上方的「用时」展开。运行中的子任务在该行提供追问和停止，输入区显示可移除的接收者。会话标题打开搜索与切换浮层。选角、分章、归属、章节音频、连播与选区建议复用 `Card` 的 `muted` 表面，常规任务进度沿用会话底色。

助手选角用输入区承载唯一的试听决定。就绪项预选，选择与文字编辑分开，共用段落只展示一次。标题可收起，长列表只在中间滚动，生成数量与按钮保持可见。对话中只保留同一任务的当前进度。结果按角色展示首选，音色信息行右侧显示「采用」或带勾的「当前绑定」。试听独占下一行，波形图标在按钮内，播放时原位换成暂停。活动录音使用限宽滑条和等宽数字，调整进度时不使用弹簧动效。详情按需展开。

## 带来源信息的操作菜单

- 使用 shadcn 的菜单分组和分隔线。先显示来源，再放定位、编辑和追加文件等操作。每组按任务排列。
- 来源标签和状态用 12 px 次要文字，文件名和操作用 14 px 正文。文件名可截断，悬停时可查看全名。元信息各行间距为 4 px。
- 菜单外沿留 8 px。操作行至少 32 px 高，左右内距和图标到文字的距离各为 8 px。分隔线上下各留 8 px，同组操作共享一条文字起始线。
- 表面、分隔线和次要文字使用 `popover`、`border` 和 `muted-foreground` 主题变量。章节标题菜单是这套规则的实现。[shadcn Dropdown Menu](https://ui.shadcn.com/docs/components/base/dropdown-menu)

## 工作区属性面板

- 面板内容共用 16 px 内边距。不同任务区块之间使用分隔线，两侧各留 16 px。标题用 14 px 半粗体，来源、保存状态和辅助信息用 12 px 次要文字。
- 同组字段间距为 12 px，标签与控件间距为 8 px。窄面板中的字段纵向排列，控件与区块标题共用左侧对齐线。
- 优先显示当前对象及可直接编辑的值。单组次要详情使用无边框的文字折叠入口，左侧箭头在收起时向右、展开时向下。展开内容与入口相隔 12 px。[shadcn Field](https://ui.shadcn.com/docs/components/base/field) · [shadcn Collapsible](https://ui.shadcn.com/docs/components/base/collapsible) · [Apple Disclosure Controls](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls)
- 音色通过可搜索的下拉框选择，分组标题展示模型名称和图标，声音绑定的当前状态独立展示。[shadcn Combobox](https://ui.shadcn.com/docs/components/base/combobox#with-groups-and-collection)
- 音色下拉框的搜索框、选项高亮区和组间分隔线共用 8 px 外沿。分组图标占 24 px，与标题相隔 8 px。音色文字距选项行左缘 20 px，选项行至少高 32 px。标题用 12 px 次要文字，选项用 14 px 正文。标题与选项相隔 4 px，组间分隔线上下各留 8 px。
- 片段属性从已保存的归属确定配音对象。声音区显示工程级绑定。角色可在片段属性内选择或更换音色，绑定由用户确认。工程旁白的绑定在角色中心设置。[ElevenLabs Audiobooks](https://elevenlabs.io/docs/eleven-creative/products/audiobooks#character-casting)
- 试听用小任务卡片，标题显示音色和模型，右上角显示任务阶段，正文预览生成所用的原文。操作行用图标切换播放和暂停，绑定用文字按钮，关闭结果用右侧图标。图标控件提供提示和可访问名称。资源下载使用宿主进度，合成使用不定进度指示。工作台按工程、章节、配音对象和所选段落显示本次会话的试听任务。试听文字来自实际请求，默认至多三行，截断时可展开。音色库原样播放的素材明确标为参考录音。[shadcn Card](https://ui.shadcn.com/docs/components/base/card) · [Carbon Progress](https://www.carbondesignsystem.com/building-blocks/core/components/progress-bar/guidelines)
- 预置音色按本机朗读顺序展示可用模型，个人音色仍独立分组。首次生成角色参考时在原试听位置标明准备阶段，后续试听与制作复用该参考。已完成的助手任务留在历史中，底栏只给出仍需用户处理或可继续的任务入口。

## 资源列表

- 模型中心的语音合成模型与音色设计引擎、音色中心的预置音色与我的音色共用一套列表骨架。页头、工具栏、列表区和底栏共享全宽流式画布（两侧内距 20 px，段间距 16 px），线性页签移除水平内距以贴齐内容左缘；页头、工具栏和底栏固定，只有列表区内部滚动，底栏下沿为常驻播放器留白。书架与创建音色页同样采用全宽流式与页头对齐，仅单列居中流程页（如导入小说）将页头与正文同收束在居中列内。[资源列表骨架](src/components/resource-list.tsx) · [shadcn Dashboard 数据表格](https://ui.shadcn.com/blocks/dashboard-01)
- 工具栏左侧是搜索与筛选，搜索框宽 16rem、高 32 px，控件间距 12 px；右侧是批量操作和视图切换，控件间距 8 px。两侧分别贴齐列表的左右缘，右侧操作组换行后仍靠右，空间不足时整侧换行。
- 表格视图是 14 px 圆角的描边容器内的真实表格，表头高 40 px 并在容器内粘附，单元格左右内距 12 px、上下 8 px。名称列占满剩余宽度，其余列按固定上限截断；数量、时长、大小和时间右对齐并用等宽数字。列表窄于 640 px 收起能力列，窄于 520 px 收起其余次要列，只留名称、资源状态和进入箭头；列表区最小高度 176 px。[shadcn Table](https://ui.shadcn.com/docs/components/base/table)
- 卡片视图是自适应网格，卡片最小宽 15rem、间距 12 px、内距 12 px。标题行左侧依次是可选的勾选框、模型标识和名称，右侧是资源状态和进入箭头；说明独占一行，次级信息在底部一行并在放不下时截断。整卡是一个以名称命名的按钮。[shadcn Item](https://ui.shadcn.com/docs/components/base/item)
- 整行可点由行级点击处理实现，行内的名称按钮和勾选框自行响应；表格行上不放拉伸的覆盖层。进入箭头只作提示，不单独响应。
- 嵌在表单里的小列表（创建音色页在所选设计引擎未就绪时列出的引擎）用同一套表格样式，但按内容撑高并随页面滚动，不占满剩余高度，也不带分页底栏；外层区域保留列表名称。[创建音色](src/components/voices/design-resources.tsx)
- 语音合成模型、音色设计引擎、预置音色和我的音色首次读取时从结果区顶部显示表格或卡片骨架，固定工具栏直接显示。已有快照刷新时保留结果，工具栏显示读取指示。空库、搜索无结果和首次读取失败共用结果区中心，分页仅随实际结果显示。书架、朗读顺序、音色候选、文本模型连接与选择、全局搜索和播放列表按各自的卡片或行形状显示骨架，状态在所属区域居中。[Carbon 加载](https://www.carbondesignsystem.com/building-blocks/core/patterns/loading) · [Carbon 空态](https://www.carbondesignsystem.com/building-blocks/core/patterns/empty-states)
- 视图切换是两枚相连的分段图标按钮（表格、卡片），两个图标均为线框，当前视图常显按下底色，名称由提示和无障碍名称提供。模型页与音色页各记各的选择，并在会话内跨分类保留。[shadcn Toggle Group](https://ui.shadcn.com/docs/components/base/toggle-group)
- 资源状态按是否需要关注分级：已就绪与未下载用普通文字，下载中与准备中用次要徽章，暂停与部分就绪用警告徽章，失败用错误徽章。下载与准备进度在行底画 3 px 细条，暂停时改用次要文字色；没有预置音色能力的模型不显示数量，用占位符。
- 底栏左侧是条数与每页行数，右侧是数字页码，页码右缘与工具栏右侧的视图切换对齐同一条边。同一行放不下时页码整组换到下一行，仍靠右，不横向溢出。只有一页时只显示条数；条数超过 20 才出现每页行数（20、50、100，向上展开）。首页和末页始终可见，当前页前后各保留一页，其余折叠为省略号。列表窄于 640 px 时上一页与下一页只留箭头，窄于 560 px 时范围文字让位给总数。[shadcn Pagination](https://ui.shadcn.com/docs/components/base/pagination) · [GitLab Pajamas 分页](https://pajamas.gitlab-components.gitlab.io/?path=/docs/base-pagination--docs)

## 朗读设置与模型推荐

- 推荐写在它所影响的界面里。模型中心不放页顶推荐面板：推荐先准备（或作为轻量备选）的模型在列表行内、名称旁加次要徽章，依据写在资源状态下方的一行次要文字（如「已验证可在本机 CPU 合成」），卡片视图把徽章与依据放在底部一行，标题行仍只有名称与资源状态；没有任何可推荐的模型时，在工具栏下方用一行状态文字说明原因，不给任何行加徽章。播放栏缺少旁白时仍就地显示推荐、阻碍与准备入口。[Apple HIG Settings](https://developer.apple.com/design/human-interface-guidelines/settings) · [推荐标记](src/components/models/speech-recommendation.tsx)
- 设置的「朗读」分区承载任务级选项。首行左侧是一句默认旁白说明（模型与音色由下面的顺序自动选出），右侧是「书籍语言」选择，顺序按这种语言判断适用性；内容列放不下时选择换到说明下方。读取失败时只显示读取失败与重试，不下「没有可朗读模型」的结论。[朗读分区](src/components/settings/speech-settings.tsx)
- 「自动选择顺序」每行从左到右是拖动手柄、模型标识、名称与一行依据（阻碍原因、设备、验证情况、起播耗时，以间隔点连接），行尾是行菜单：上移、下移、置顶、在模型中心查看。不参与自动选择的模型列在「尚不参与自动选择」之下并写明原因，尚未就绪的提供「前往准备」。行间用分隔线，不包卡片。
- 拖动只认手柄，名称与菜单不触发拖动；键盘路径是聚焦某一行后按空格抓取、上下方向键移动、空格放下。拖动的每一步先留草稿、停顿后保存，菜单操作立即保存；保存失败时回到调整前的顺序并就地说明。手动排序后标题右侧显示「已手动排序」徽章与描边的「恢复自动顺序」，恢复后两者消失。[motion Reorder](https://motion.dev/docs/react-reorder) · [Apple HIG Drag and drop](https://developer.apple.com/design/human-interface-guidelines/drag-and-drop)
- 入口有两处：模型中心页头的「朗读设置」（在「存储设置」之前），以及「本书音频设置」弹层里旁白选择上方的一行文字按钮。从弹层进入时，退出设置后焦点回到弹层的触发按钮。

## 试听评价与盲听

- 赞与踩是带提示的图标切换按钮，按下态用次要底色；踩下后旁边出现「点踩原因」下拉（不指定原因、声音不贴角色、读错或有杂音、生成等太久），再次点击同一按钮取消。重录待采用的评价前有「这段重录」引导词，一次重录多段时以「第 N 段」为组名。[shadcn Select](https://ui.shadcn.com/docs/components/base/select)
- 双样本盲听每段是一个块：通栏的试听按钮，其下一行是音色与「采用绑定」（投票前不显示身份），评分独占一行并有读屏组名。两段都起播后在同一行给出三个相连的分段按钮（更喜欢 A、更喜欢 B、无明显差别），之前只显示「听完两段后才能选择」。[shadcn Toggle Group](https://ui.shadcn.com/docs/components/base/toggle-group)
- 重录完成后的就地决定分四行：状态、试听当前片段与重录片段、可选的评价、放弃与采用。可选的评价不夹在试听与必做的决定之间。[重录决定](src/components/projects/chapter-audio-controls.tsx)

## 破坏性确认与短暂提示

- 不可恢复的删除先在 `AlertDialog` 中确认。标题写动作和对象（「删除连接「名称」？」），正文只说明一并删除的内容，不重复疑问。取消在前、破坏性按钮在后，初始焦点在取消。进行中禁用两个按钮并忽略关闭请求，失败原因以 `role="alert"` 留在弹窗内。删除小说、移除音色候选与关闭窗口的确认同此；弹窗打开期间全局快捷键暂停。由宿主弹出系统对话框的删除（库内音色）不叠加第二层确认。[shadcn Alert Dialog](https://ui.shadcn.com/docs/components/base/alert-dialog)

## 弹窗与对话框

- 常规弹窗统一采用 `DialogContent` 的 `padding="none"` 三段壳层：固定页头（`DialogHeader`，`px-5 py-4 pr-12 border-b` 与右上角 `top-3.5 right-3.5` 关闭键基线对齐）、内部滚动正文区（`px-5 py-4`）、吸底操作栏（`DialogFooter`，`px-5 py-3.5 border-t bg-muted/50`）。详情类弹窗页头使用 `DetailHero`，在同套基线上以柔灰底色承载图标、标题、徽章与元信息。[弹窗原语](src/components/ui/dialog.tsx) · [详情页头](src/components/detail-hero.tsx)
- 宽度按内容密度分级：紧凑确认与短表单用 `sm:max-w-md`（28rem）；标准列表、详情与中等表单（含 `scrollable="standard"` 与 `AuxiliaryDialog`）默认 `sm:max-w-lg`（32rem）；含原文摘录或复杂检查项的用 `sm:max-w-xl`（36rem）；大集合与批量导入（`scrollable="large"`）默认 `sm:max-w-2xl`（42rem），标题规则与分章方案等宽表弹窗放宽至 `sm:max-w-3xl` / `sm:max-w-4xl`。
- 操作栏统一左弱右强：重置草稿、放弃导入、存储设置等辅助/重置操作用 `ghost` 按钮靠左（`sm:mr-auto`），右侧依次为 `outline` 取消/关闭与实底主操作。
- **居中弹窗与非模态检查器／内联工作区边界（2026-12-11）**：高频迭代、涉及异步音频生成或需对照主内容调整的操作不再放进阻塞式居中弹窗。音色中心（「预置音色」与「我的音色」）使用右侧非模态检查器（`VoiceInspectorSplit` / `VoiceInspector`，`>=1024 px` 并排分栏、`<1024 px` 贴右滑出，底缘预留 `var(--voice-player-inset, 0px)` 避让常驻播放器），列表支持原地切换与行内原始录音快捷播放；角色中心的「设计新音色」内联在角色详情内并在提交后保持展开；音色候选卡片的「试听配置」原地展开；章节工作台的「本书音频设置」采用贴右非模态抽屉，跨章保持打开且不遮挡正文与播放栏。居中弹窗仅用于一次性确认、独立短任务或低频结构化配置（破坏性确认、模型中心详情、导入音色包、高级选项、管理音色、导出任务、生成前检查等）。非模态检查器与内联面板使用语义 `<section aria-label=...>`（`region` 角色而非 `dialog`），并在存在嵌套浮层时让 `Escape` 优先关闭最上层浮层。[音色检查器](src/components/voices/voice-inspector.tsx) · [角色中心](src/components/projects/character-center.tsx) · [候选卡片](src/components/voices/voice-candidate-card.tsx)
- 2–3 项固定短选项（全应用计算/合成设备、制作方式、播放方式、导入方式）统一采用 `SegmentedControl`（底层保持 `RadioGroup` 无障碍语义，视觉为贴内容宽度 `w-fit` 的柔灰轨道 + 浮起滑块，不占满整行、不显示单选圆点，选项可配 `size-3.5` 前置线性图标）；设备名称统一经 `synthesisDeviceLabel` 格式化为 `CPU` / `Metal` / `CUDA`。无可用设备时以等高只读占位说明原因。[分段切换原语](src/components/ui/segmented-control.tsx)
- 短暂提示（toast）位于窗口顶部居中，宽 24rem，距窗口上沿 16 px，5 秒后自动消失，可关闭。多条提示最新在前，较早的在下缘露出 12 px；悬停展开后按 12 px 间距向下排列，向上滑出关闭。[shadcn Toast](https://ui.shadcn.com/docs/components/base/toast)
- 提示写明已处理的对象（「已删除连接「名称」」「已删除《书名》」），只用于对象已离开当前视图的成功：删除小说、服务连接、库内音色，移除音色候选，清理旧密钥。触发控件仍在原位的成功就地确认，失败和待处理状态留在所属区域。
- 触发控件随对象一起消失时，焦点落到页面焦点顺序里最近的控件；列表有固定落点（「添加连接」、音色搜索框）时用固定落点。
- 视口只在根路由挂载一次。图标取自项目图标模块，成功、信息、警告、错误与加载各用一个。关闭按钮的无障碍名称可翻译，在提示展开或获得焦点前对辅助技术隐藏。视口是 polite 的 live region，名称随界面语言变化；提交过回执的页面不再另设仅读屏可见的重复文字。提示节点带 `role="dialog"`，按角色查找弹窗时要把它排除。

## 常驻播放栏

- 播放栏保持 44 px 单行，分左、中、右三区。左区只显示只读状态，中间是上一章、播放／暂停和下一章，右区集中全部操作。播放键对齐整条播放栏中线，左右内容变化时不移动。[Spotify 桌面端改版](https://9to5mac.com/2023/06/20/spotify-launches-new-desktop-experience) · [Apple Music 窗口说明](https://support.apple.com/guide/music/customize-the-music-window-mus0cec331d6/mac)
- 左区从左到右是播放会话指向的章名、批次就绪章数、本章制作状态或播放提示，时间紧靠走带。章名用 12 px 半粗体主文字，其余用 12 px 次要文字和等宽数字，间距 8 px。状态文字可截断，时间不截断。左区不放置按钮。
- 右区从左到右依次是随状态出现的上下文操作、次要入口、主操作，之后是一条 16 px 高的分隔线和锚定右缘的工具图标组，顺序为播放列表、本书音频设置、版本、轨道开关。按钮高 28 px，间距 4 px。只有工具图标时不画分隔线。[播放栏实现](src/components/projects/chapter-audio-controls.tsx)
- 问题在左区说明，处理入口在右区。缺少音色等阻塞显示为左区带警示图标的摘要，右区用描边的「生成前检查」打开弹窗，两者共用同一个警示图标。主操作是右区唯一的实底按钮，右缘稳定，文案变长时向左生长。
- 右区放不下时次要入口先让位：它的基准宽度为 0，按剩余空间生长，右区不足 300 px（英文 390 px）时文字收起为图标，名称保留在按钮上。主操作保持完整，实在放不下才整组换行。

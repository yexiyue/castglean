---
name: CastGlean
description: 有声书制作工作台的官方组件基线
---

## 视觉基线

2026-11-18 恢复 **shadcn Base Nova + Neutral** 和 **assistant-ui Base UI** 默认样式。颜色、圆角与字体以 [主题入口](src/index.css) 的官方配置为准。项目新增的视觉规范由后续迭代逐项制定。

2026-12-02 起，界面操作和状态图标采用 IconMCP 线框图形。图标使用 16 单位画布，默认线宽为 1.35 单位，线帽和转角均为圆形。图标继承控件文字颜色，跨主题按同一套语义取色。尺寸由控件控制，纯图标导航和按钮通过提示与可访问名称标明动作。[图标模块](src/components/icons.tsx)

AI 助手入口和欢迎态共用带星芒的对话框。章节分析用文档扫描，选区归属建议用带星芒的批注，音色设计用带星芒的扬声器，推荐绑定用带声波的人像。分章、规则比较和会话分叉各用文件拆分、文件差异和对话分支图形。[助手快捷任务](src/components/projects/imported-workspace.tsx) · [工具图标](src/components/assistant-ui/tools/tool-presentation.ts)

工作台顶部的目录与右侧面板使用镜像图标。面板展开时，箭头指向要收起的边缘；面板收起时，箭头指向要打开的方向。箭头随状态在 160 毫秒内转向，目录分组和音频轨道的箭头随展开状态旋转。系统开启减少动态效果时立即切换方向，并暂停助手工具状态图标的旋转。[面板图标](src/components/projects/panel-toggle-icon.tsx)

工作台继续使用紧凑导航、独立滚动区和可调整的分栏。品牌标识与正式图像沿用 [品牌资产](docs/brand.md)。错误、状态和交互须有可读文本或无障碍名称。原文选择与字节坐标遵循 [工程约定](docs/engineering.md)。

## 工程助手侧栏

正文、用户气泡和结果卡使用 14 px 档位，一级与二级 Markdown 标题为 16 px。每条回复用一个可折叠活动组汇总思考、工具和子任务，按宿主记录的顺序显示。活动列表内部滚动，详情在行内展开。运行中的子任务在该行提供追问和停止，输入区显示可移除的接收者。会话标题打开搜索与切换浮层。选角、分章、归属、章节音频、连播与选区建议复用 `Card` 的 `muted` 表面，常规任务进度沿用会话底色。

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
- 试听用小任务卡片，标题显示音色和模型，右上角显示任务阶段，正文预览生成所用的原文。操作行用图标切换播放和暂停，绑定用文字按钮，关闭结果用右侧图标。图标控件提供提示和可访问名称。资源下载使用宿主进度，合成使用不定进度指示。按工程和角色显示本次应用会话的试听任务。[shadcn Card](https://ui.shadcn.com/docs/components/base/card) · [Carbon Progress](https://www.carbondesignsystem.com/building-blocks/core/components/progress-bar/guidelines)

## 破坏性确认与短暂提示

- 不可恢复的删除先在 `AlertDialog` 中确认。标题写动作和对象（「删除连接「名称」？」），正文只说明一并删除的内容，不重复疑问。取消在前、破坏性按钮在后，初始焦点在取消。进行中禁用两个按钮并忽略关闭请求，失败原因以 `role="alert"` 留在弹窗内。删除小说、移除音色候选与关闭窗口的确认同此；弹窗打开期间全局快捷键暂停。由宿主弹出系统对话框的删除（库内音色）不叠加第二层确认。[shadcn Alert Dialog](https://ui.shadcn.com/docs/components/base/alert-dialog)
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

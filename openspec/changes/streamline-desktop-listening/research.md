# 从书架到开听的交互复核

2026-12-19 在 CastGlean 0.1.0-rc.16 开发工作区，用 1160 × 770 的 Chromium 桌面夹具检查书架、首次使用、导入、工作台、长目录、角色、音频抽屉、三类音色、创建、模型、朗读设置和通用设置。下表记录改动前能观察到的问题与验收方法。没有把页面观察当成用户耗时或偏好调查。

| 任务 | 改动前 | 验收方法 |
| --- | --- | --- |
| 第一本书 | 顶部和引导框内都有「导入小说」，跳过后又给三段步骤 | 页面只提供一个导入动作，点击先进入导入页，拖放仍可用。跳过后可继续 |
| 继续收听 | 书名、章节、操作挤进同一个实底按钮，读取失败仅供读屏 | 长书名与章节可区分，恢复错误可见，重试仍指向原书签 |
| 开听 | 空闲时中央播放键灰显，右侧另有「开始听」 | 全界面只有一个开听动作，首次开听与暂停在同一中心线。播放甲章时浏览乙章不会切换目标 |
| 选择旁白 | 本书设置中先看到三行参数，旁白选择和试听靠后 | 方式与声音相邻，切换设备、试听和切换章节验证无误 |
| 角色换声 | 左右重复「未绑定」，选声与设计竞争，绑定后的说明分散 | 默认路径可直接选声和试听，人工保护、失效与新建议能区分 |
| 识别与试听 | 官方行内重复「试听＋名字」，技术字段和来源占多行，预置卡片模型被标识符挤掉 | 一次显示名称，听得出正在播哪项，下载、许可、冲突、故障与筛选可达 |
| 朗读与模型 | 推荐结果、偏好、技术说明和手动顺序紧挨，选择控件不对齐 | 明确默认旁白、所选偏好和调整顺序的作用。保留手动排序与失败重试 |

## 依据与采用范围

- 《Refactoring UI》作者的[标签与层级示例](https://refactoringui.com/previews/labels-are-a-last-resort)说明怎样让内容本身标识数据。书名、章名、声线优先，编号保留在需要辨别的详情里。表单保留可访问标签。
- [配色示例](https://refactoringui.com/previews/building-your-color-palette)将主操作与状态色分工。沿用原项目中性色、导航选中态和角色色，不增加第二套色板。
- [Apple 的展开控件](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls)用于安排高频与低频控件。首屏给出听什么、怎么听、如何试听，技术细节需要时查看。阻塞提示和人工确认不能折叠隐藏。
- [Windows 命令栏](https://learn.microsoft.com/en-us/windows/apps/design/controls/command-bar)将常用命令与次要命令分开。缩窄窗口优先给当前动作留空间，工具入口保持稳定。[GOV.UK 按钮规范](https://design-system.service.gov.uk/components/button/)提供以动作命名和控制主按钮数量的依据。
- [WAI 折叠模式](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)要求语义和开合状态一致。根据 [WCAG 2.2 指针目标](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)和[焦点不被遮挡](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)，检查工具按钮至少 24 个 CSS 像素或留足间距，键盘焦点不被底栏和抽屉遮住。专项检查不构成完整无障碍认证。

## 宿主补查

macOS 隔离窗口用空模型缓存导入两章 TXT 后，播放栏同时强调准备旁白和选择音色，状态仅说明设备已验证。确认下载时，按钮需容纳模型名和体积。改为显示实际缺项和单一准备按钮，播放栏与模型中心复用计划确认，容纳长模型名、存储路径、空间不足及计划失效后的再次确认。

## 2026-12-19 组件选择与复查

### 下载和后台制作

[Fluent 的进度反馈](https://fluent2.microsoft.design/components/web/react/core/progressbar/usage)和 [Carbon 的进度条规范](https://carbondesignsystem.com/components/progress-bar/usage/)把可量化进度与未知总量分开，建议说明正在处理的对象和阶段。[Spectrum 的进度环](https://spectrum.adobe.com/page/progress-circle/)可表达可量化和不确定的进度。[Base UI Progress](https://base-ui.com/react/components/progress)提供范围和状态语义。结合 [ARIA25](https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA25)，阶段变化和频繁更新的数值分开处理。

- 表格按行扫描，眼睛停在状态列。原来的 3 px 行底细条跨过名称、能力和操作，容易看成分隔线。将进度环、阶段、可用数值放进同一列。播放列表在空间相近的位置使用环和章数，读屏只报告一次章数。
- 模型详情、资源卡、应用更新和批量导入导出有更充裕的横向空间，使用线形进度条。校验期间不把已收完字节说成已安装。总量不可用时不给百分比，暂停时保持当前量，停滞单独提示。已采用录音的播放位置仍是可拖动的时间轴。
- 项目采用上述布局是根据状态单元格的可用宽度做出的决定。外部规范没有强制表格使用某一种形状。

### 助手和任务结果

[Fluent Card](https://fluent2.microsoft.design/components/web/react/core/card/usage)把卡片作为相关内容的独立入口。[assistant-ui 的 Thread](https://www.assistant-ui.com/docs/ui/thread)和[工具结果](https://www.assistant-ui.com/docs/tools/tool-ui)区分消息、工具执行与交互。右侧面板常见宽度只有 320 px，内部再叠卡片、重复显示标题和执行状态会挤掉主要动作。

- 一条结果只保留一处标题区。确认、采用、试听和查看原处直接可用，低频操作及放弃移至菜单。按角色分行，候选细节按需展开。工具执行仅在当前步骤显示动态反馈。
- 需要回答的问题和待确认试听方案占用输入区，保留普通草稿。没有连接时提供设置入口，加载或读取失败不能被误认为未配置。制作结果按宿主返回的范围展示，一次打开相应章节，不触发其他操作。

### 弹窗、抽屉和键盘

[Fluent Dialog](https://fluent2.microsoft.design/components/web/react/core/dialog/usage)、[Carbon Modal](https://carbondesignsystem.com/components/modal/usage/)和 [WAI-ARIA 对话框模式](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)用于核对标题、正文、操作层级、初始焦点与退出路径。保留 [Base UI Dialog](https://base-ui.com/react/components/dialog) 和 [Alert Dialog](https://base-ui.com/react/components/alert-dialog) 的语义。按需展开采用 [Disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)，悬停说明依照 [Tooltip](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/)，页签依照 [Tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)。

| 对象 | 旧标题区 | 单行标题区 | 保留信息的位置 |
|---|---:|---:|---|
| 语音模型、设计引擎 | 103 px | 45 px | 资源、能力和设备在正文，低频标识和限制在详情 |
| 导入 | 83 px | 45 px | 文件与导入范围放在选择项附近 |
| 音色详情 | 171 px | 45 px | 模型和可用状态紧邻试听文本，操作在底部 |

默认字号下单行 45 px 含分隔线，文字与关闭键中心距顶部均为 22 px。380 px 宽中文压力场景中长音色名换成两行，标题区高 69 px。关闭仍对齐首行。具体尺寸根据项目文字、按钮与窗口实测确定。正文独立滚动，许可、将下载的大小、不可恢复后果与错误仍须可见。

在被其他窗口遮挡的 macOS WebView 复现透明首帧、折叠内容零高度与旧页签标线。浏览器[可能暂停后台动画帧](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame)。可操作内容的初始可见性不能交由动效决定，前后键盘焦点必须与所见内容一致。对应实现与复验见[阶段验收](validation.md)。

[Base UI Collapsible](https://base-ui.com/react/components/collapsible) 负责展开语义与触发器关系。详情直接参与自然布局。后台 WebView 复验见[操作与焦点](../../../docs/knowledge/lessons/desktop-webview-state.md)。

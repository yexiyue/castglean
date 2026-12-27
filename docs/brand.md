# TaleTwill · 织声

2026-12-27，第三版。原名 CastGlean · 拾角。仓库为 [yexiyue/taletwill](https://github.com/yexiyue/taletwill)。

## 名称与定位

TaleTwill 是本地优先的多角色有声书制作与收听工具。中文名为织声，标语为「用声音，编织故事。」

## 视觉概念

采用用户选定的第④版双 T，保留平齐的基线和窄斜切。应用图标使用深墨绿 `#001F18` 底和白色字形，不加红色切口。透明标志用于导航栏，深色背景使用白色字形。

吉祥物织织（Zhizhi）沿用 B 版纸艺猫头鹰，手捧红书，在复古麦克风前朗读。吉祥物和标志分别使用。

官网和仓库首页使用黑底白色双 T。标志保持静止，蓝绿色光束从上方透下，向正文逐渐淡出。首屏右上角可以暂停首页动效。首访统计提示在桌面右下角，手机上靠底居中。系统偏好减少动态效果或浏览器无法运行 WebGL 2 时，显示同一构图的[静态背景](../website/src/underwater.webp)。

下载入口用蓝绿色高光回应指针和键盘焦点，环绕的星光留给 GitHub。试听封面和功能插图沿用像素画风格。工作台光束落在截图上沿，截图本身保持静止。组件和素材来源见[官网说明](../website/README.md#交互)。

## 品牌色与界面主题

| Token | 色值 | 用途 |
| --- | --- | --- |
| `ink` | `#123D39` | 标题、主轮廓与高对比文字 |
| `paper` | `#F4EBDD` | 品牌底色、纸页与温暖留白 |
| `vermilion` | `#C65A43` | 喙、书签、证据索引等少量强调 |

这些色值属于品牌资产，不直接充当应用主题 token。桌面工作台自 2026-11-18 起采用 shadcn Base Nova + Neutral 官方视觉基线，运行时颜色与几何以 [`src/index.css`](../src/index.css) 和共享控件为准，见[官方视觉基线](knowledge/decisions/default-ui-baseline.md)；此前的「静阅青」主题是历史方案。替换主题时一并验证状态色、边界和焦点色的亮暗配对。正式标志及品牌资产保持独立，界面设计约定见 [DESIGN.md](../DESIGN.md)。

产品界面标题与正文使用无衬线字体，中文使用系统字体。官网通过 Fontsource 自托管 Geist，字体许可随站点提供。官网的背景、正文与播放进度颜色见[站点变量](../website/src/tokens.css)。

## 文件与使用

| 文件 | 背景 | 建议用途 |
| --- | --- | --- |
| [logo.svg](../assets/brand/logo.svg) | 深墨绿 | Tauri 图标母版，网页副本为 public/favicon.svg |
| [mark.svg](../assets/brand/mark.svg) | 透明 | 官网主视觉和导航栏标志 |
| [logo.png](../assets/brand/logo.png) | 圆角外透明 | 项目标志和头像 |
| [mascot.png](../assets/brand/mascot.png) | 透明 | 文档插图、教程、后续产品空状态 |
| [readme-weave.png](../assets/brand/readme-weave.png) | 黑色 | README 横幅和官网分享图 |
| [readme-cover.png](../assets/brand/readme-cover.png) | 暖纸白 | 带织织的备选介绍封面 |
| [generation-prompts.md](../assets/brand/generation-prompts.md) | 文本 | 最终提示词及参考关系 |
| [manifest.json](../assets/brand/manifest.json) | JSON | 原始尺寸、透明状态、文件摘要与生成来源 |

标志周围保留至少约四分之一标志高度的留白。保持长宽比和斜切细节，避免横向拉伸。照片和复杂纹理上优先增加纯色承托区，不叠加发光或渐变。

小尺寸优先使用矢量标志。官网站点图标见 [favicon.svg](../website/public/favicon.svg)。

桌面应用图标由 `pnpm exec tauri icon assets/brand/logo.svg` 生成。`src-tauri/icons/` 保留桌面所需的 PNG、Windows ICO 与 macOS ICNS，Tauri 打包配置引用这些资源。Windows 的安装程序与卸载程序也使用同一份 `icon.ico`。设置的“关于”分区复用主标志和吉祥物，版本号读取 `src-tauri/tauri.conf.json`，不维护另一份显示版本。

封面适合横向展示，但不是已上传的 GitHub social preview。若后续设置仓库 social preview，应另按平台尺寸与文件限制制作，避免自动裁切遮住名称。

## 来源与授权

双 T 按选定的设计稿描绘为 SVG，织织由 imagegen 生成。两张横幅均用浏览器排版。生成过程与文件摘要见[资产记录](../assets/brand/generation-prompts.md)和[清单](../assets/brand/manifest.json)。品牌标志和吉祥物随仓库按 MIT 提供。官网的光束和交互动效采用 [React Bits 组件](../website/src/components/react-bits/)，[MIT + Commons Clause 许可](../website/public/react-bits-license.txt)随站点分发。

## 文案规则

使用“角色分析”“台词归属”“原文证据”“人工修正”。结果不确定时明确表达未知或候选，避免“百分之百识别”“零幻觉”等未经验证的宣传。界面能力与研究路线均以实际交付状态为准。


## 桌面界面的圆角与间距

圆角与间距沿用 shadcn Base Nova 共享控件的默认值和 `--radius-*` 语义变量，亮暗主题保持相同几何尺寸，不在页面中单独覆盖输入框或按钮圆角。此前的 10/8/12/16px 四档 token 是已被官方基线取代的历史方案。

头像、播放轨道保留圆形；与窗口贴合的侧栏、分隔线分区保持直角。圆角不代表每个分区都需要卡片外壳。表单标签在控件上方，低频参数折叠到明确命名的高级选项。

搜索框统一支持清除按钮与 Escape：有内容时清空并保留焦点；空搜索框的 Escape 交由所在弹窗处理。批量操作只在存在可操作条目时显示，选中数量只在实际选择后显示。


2026-11-07 上下文布局：集合页用约 48px 的分类/操作栏取代重复标题说明；创建页显示返回路径，必要说明放在相应输入附近。应用侧栏通常为 208px，使用 sidebar 底色，工作表面使用 card 底色；辅助候选用弱底色及分隔线，避免层层卡片。保留语义标题、可访问名称与明确焦点。依据与验证见[桌面上下文栏与任务流程减负](knowledge/decisions/desktop-workflow-layout.md)。2026-11-17 起，应用级侧栏与工程侧栏改为 56px 纯图标栏，名称由悬停提示与无障碍名称提供，见[图标导航栏决定](knowledge/decisions/icon-navigation-rails.md)。

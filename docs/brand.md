# TaleTwill · 织声

2026-12-27，第三版。原名 CastGlean · 拾角。仓库为 [yexiyue/taletwill](https://github.com/yexiyue/taletwill)。

## 名称与定位

TaleTwill 是本地优先的多角色有声书制作与收听工具。中文名为织声，标语为「用声音，编织故事。」

## 视觉概念

采用用户选定的第④版双 T，保留平齐的基线和窄斜切。应用图标使用深墨绿 `#001F18` 底和白色字形，不加红色切口。透明标志用于导航栏，深色背景使用白色字形。

吉祥物织织（Zhizhi）沿用 B 版纸艺猫头鹰，手捧红书，在复古麦克风前朗读。吉祥物和标志分别使用。

## 品牌色与界面主题

| Token | 色值 | 用途 |
| --- | --- | --- |
| `ink` | `#123D39` | 标题、主轮廓与高对比文字 |
| `paper` | `#F4EBDD` | 品牌底色、纸页与温暖留白 |
| `vermilion` | `#C65A43` | 喙、书签、证据索引等少量强调 |

这些色值属于品牌资产，不直接充当应用主题 token。桌面工作台自 2026-11-18 起采用 shadcn Base Nova + Neutral 官方视觉基线，运行时颜色与几何以 [`src/index.css`](../src/index.css) 和共享控件为准，见[官方视觉基线](knowledge/decisions/default-ui-baseline.md)；此前的「静阅青」主题是历史方案。替换主题时一并验证状态色、边界和焦点色的亮暗配对。正式标志及品牌资产保持独立，界面设计约定见 [DESIGN.md](../DESIGN.md)。

产品界面标题与正文使用无衬线字体，正文依赖系统中文字体保持可读；代码用等宽字体。当前封面文字已栅格化，不附带或要求安装商业字体。不要在小字号正文使用过多装饰字形。

## 文件与使用

| 文件 | 背景 | 建议用途 |
| --- | --- | --- |
| [logo.svg](../assets/brand/logo.svg) | 深墨绿 | Tauri 图标母版，网页副本为 public/favicon.svg |
| [mark.svg](../assets/brand/mark.svg) | 透明 | 导航栏标志 |
| [logo.png](../assets/brand/logo.png) | 透明 | 项目标志、头像与应用图标的基础稿 |
| [mascot.png](../assets/brand/mascot.png) | 透明 | 文档插图、教程、后续产品空状态 |
| [readme-cover.png](../assets/brand/readme-cover.png) | 暖纸白 | README 和项目介绍的横向封面 |
| [generation-prompts.md](../assets/brand/generation-prompts.md) | 文本 | 最终提示词及参考关系 |
| [manifest.json](../assets/brand/manifest.json) | JSON | 原始尺寸、透明状态、文件摘要与生成来源 |

标志周围保留至少约四分之一标志高度的留白，避免裁掉书页尖端。保持长宽比，不横向拉伸。照片和复杂纹理上优先增加纯色承托区，不叠加发光或渐变。

小尺寸优先使用主标志，不使用完整吉祥物及证据卡。当前提供 PNG 原稿，尚未提供手工矢量重绘、字体文件或多尺寸 favicon；未来按实际载体制作并验收。

桌面应用图标由 `assets/brand/logo.png` 通过 `pnpm tauri icon` 生成；`src-tauri/icons/` 保留桌面所需的 PNG、Windows ICO 与 macOS ICNS，Tauri 打包配置引用这些资源。设置的“关于”分区复用主标志和吉祥物，版本号读取 `src-tauri/tauri.conf.json`，不维护另一份显示版本。

封面适合横向展示，但不是已上传的 GitHub social preview。若后续设置仓库 social preview，应另按平台尺寸与文件限制制作，避免自动裁切遮住名称。

## 来源与授权

本套图片使用内置 image_gen 生成，先生成主标志，再以主标志生成吉祥物，最后引用两者生成封面。生成日期为 2026-10-06，提示词已保存。资产随本仓库按 MIT 提供；不混入第三方小说封面、模型标识或字体文件。

## 文案规则

使用“角色分析”“台词归属”“原文证据”“人工修正”。结果不确定时明确表达未知或候选，避免“百分之百识别”“零幻觉”等未经验证的宣传。界面能力与研究路线均以实际交付状态为准。


## 桌面界面的圆角与间距

圆角与间距沿用 shadcn Base Nova 共享控件的默认值和 `--radius-*` 语义变量，亮暗主题保持相同几何尺寸，不在页面中单独覆盖输入框或按钮圆角。此前的 10/8/12/16px 四档 token 是已被官方基线取代的历史方案。

头像、播放轨道保留圆形；与窗口贴合的侧栏、分隔线分区保持直角。圆角不代表每个分区都需要卡片外壳。表单标签在控件上方，低频参数折叠到明确命名的高级选项。

搜索框统一支持清除按钮与 Escape：有内容时清空并保留焦点；空搜索框的 Escape 交由所在弹窗处理。批量操作只在存在可操作条目时显示，选中数量只在实际选择后显示。


2026-11-07 上下文布局：集合页用约 48px 的分类/操作栏取代重复标题说明；创建页显示返回路径，必要说明放在相应输入附近。应用侧栏通常为 208px，使用 sidebar 底色，工作表面使用 card 底色；辅助候选用弱底色及分隔线，避免层层卡片。保留语义标题、可访问名称与明确焦点。依据与验证见[桌面上下文栏与任务流程减负](knowledge/decisions/desktop-workflow-layout.md)。2026-11-17 起，应用级侧栏与工程侧栏改为 56px 纯图标栏，名称由悬停提示与无障碍名称提供，见[图标导航栏决定](knowledge/decisions/icon-navigation-rails.md)。

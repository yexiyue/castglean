# 验证记录

2026-12-07 在浏览器夹具中验证工作台播放栏与跨页播放栏的三区结构。验证对象是工作树中未提交的实现。

## 自动化检查

- `tsc`、Lint、27 个文件的 121 项单测、Lingui 严格编译与前端构建通过。Lint 保留 14 条既有警告，都在未改动的 ui 组件里。`openspec validate --strict` 对本变更与 `refine-chapter-audio-workbench` 通过。
- 新增 `e2e/chapters/playback-bar-zones.spec.mjs`：中英文各在 900 与 1440 宽度下断言播放键中心与播放栏中心重合、栏高 44、左区没有可聚焦控件、右区无裁切。4 项通过。
- 更新 6 个依赖旧位置的用例：`continuous-chapter-listening`、`chapter-cross-navigation`、`refined-chapter-audio`、`chapter-direct-editing`、`chapter-workflow-status`、`chapter-audio-redo`。连同新增用例分批定向运行，修正后复跑的 60 项全部通过。

## 全量套件与基线对照

全量 252 项单 worker 运行 40.9 分钟：239 通过，13 失败。把 13 项放回未改动的提交 `34e9714e` 复跑后分成两类。

11 项在基线的同一行以同一原因失败，属于存量失败：

- `chapter-analysis-task` 两项：等不到助手时间线的 `reasoning-trigger`。
- `chapter-agent`、`shortcut-help`：设置分类已渲染为链接，用例仍按按钮查找。
- `chapter-voice-picker`：1024 宽加载后默认不打开右侧面板。
- `whitespace-route`、`desktop-polish`：整项超时。
- `theme-contrast`：浅色 43 个颜色变量对深色 35 个。
- `profile-draft`、`profile-recovery`：角色页的声音画像输入框不可见。
- `navigation-links`：首页卡片的键盘焦点环断言。

其余 2 项在基线与本次改动上单独运行都通过，本次改动上各重复 3 次，9 项全过：

- `continuous-route`：连续阅读虚拟滚动在第 75 行等待重新读取超时。
- `panel-toggle-motion` 箭头动画：第 49 行断言 160 ms 补间有中间帧。

服务器就绪后用 10 个进程占满 CPU 再跑这两项，基线与本次改动上都在全量运行时的同一行失败（基线 2 项、本次改动 3 项）。它们对主线程可用时间敏感，不是确定性回归。全量运行期间本机还有其他会话在编译 Rust（12:51 见到两个各占约 87% CPU 的 `rustc`，不属于本次验证），当时的负载没有被记录，这一点是事后推断。

## 浏览器检查

- 9 种状态在 1440、1000、900 宽度下各出中英文截图（英文为深色）：空闲、旁白生成中、旁白就绪播放、多角色缺音色、多角色就绪播放、轨道展开、连播批次缺音色、片段失败、他章生成。逐张目检，左区只有文字与图标，操作都在右区。
- 900 宽英文下次要入口收为 36 px 图标，主操作完整；900 宽中文保留「生成前检查」全称；1000 宽英文次要入口文字带省略号截断。
- impeccable 的布局检测器在改动前后都没有报告问题。

## 实现中发现并修掉的问题

- 检查入口改用 `data-action` 标识后，弹窗关闭时的焦点回退找不到入口。回退顺序改为「生成前检查」、主操作。
- 版本详情入口曾写成有进行中的生成才显示，任务中断后「返回原任务」消失。改为始终承载任务入口。
- 缺口重查期间把「正在检查」当成「没有结论」，按钮卸载导致键盘焦点丢失。改为重查期间沿用上一次结论并置忙。

## 未验证

- macOS 真实窗口的键盘路径、首次使用提示锚点与窄窗口布局，留到收尾统一验收。原生窗口统一验收清单在 `develop` 的 `docs/knowledge/plans/native-acceptance-checklist.md`，本变更的基点不含该文件，任务 4.3 并入 `develop` 时再加入清单的「章节音频」一节。
- Windows 未验证。
- 网易云音乐桌面端只凭日常观察，没有留存截图。

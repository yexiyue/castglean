# 归档时增量规格与主规格的层叠（OpenSpec）

日期：2026-12-07 · 适用：OpenSpec 归档与规格同步 · 关联：`openspec/changes/`、`openspec/specs/`

## 触发条件

一个变更实现完成后长期不归档，期间更晚的变更先归档，把同一能力的要求写进了主规格；此后再归档早先的变更。

## 现象

- 主规格只反映已归档变更的增量。未归档变更的 ADDED 与 MODIFIED 留在各自目录里，任务全部勾选不等于主规格已更新。2026-12-07 归档 14 个变更时，22 份增量涉及 15 个能力，其中绝大多数尚未进入主规格，`personal-listening` 的主规格也不存在。
- MODIFIED 块携带整条要求，并入时整体替换。把较早的 MODIFIED 原样写入，会丢掉后来已归档变更加进主规格的内容。
- 严格校验要求 MODIFIED 块包含主规格现有的全部场景。主规格前进后，仍在活动的旧变更会校验失败。校验只按场景名比较，场景正文不同不会报错。

## 处理方式

1. 归档前按能力列出时间线：主规格现有要求，以及每个活动与已归档变更对该能力的增、改、删，按变更创建日期排序。
2. ADDED 且主规格没有这条要求：原样并入。同名要求已存在时先判断主规格是不是更新的版本，是则不覆盖。
3. MODIFIED 与主规格不一致时先逐行比较，方向因要求而异：
   - 主规格是旧版，整体替换。
   - 两边各有对方没有的内容，做三方合并。例：`chapter-audio`「生成前检查」保留已归档混用模型变更的「回退旁白」，再加上群体归属的新句。
   - 增量的写法已被更晚的变更改掉，按现行实现改写。例：`agent-workspace`「章节工作台助手入口」的会话切换，现为点击页头会话标题的浮层。
4. 增量标为 MODIFIED、主规格却没有这个名字，多半是改名加改写，按替换处理。例：「章节生成状态归属」取代「对话内章节生成任务卡」。
5. 主规格前进使旧变更校验失败时，把它的 MODIFIED 块重建为「主规格当前内容 + 它自己的场景」。
6. 移动目录后改写引用：库内的 `openspec/changes/<名字>/` 指向归档路径，归档目录内部的相对链接多退一级。用链接检查对比移动前后的断链集合，而不是只看数量。

## 验证证据

- 归档 14 个变更：并入 40 条要求、替换 10 条、删除 1 条，新建 `personal-listening` 主规格。`openspec validate --all --strict` 69 项通过。
- 840 个 Markdown 文件的 1790 个相对链接，移动前后断链集合相同，均为既有的 95 处。

## 仍未处理

20 个活动变更里有 31 处增量与主规格不一致，归档时按上面的步骤逐条判断方向，不要整体覆盖。已确认方向的几处：

- 主规格更新，不要回写：`add-manual-speaker-attribution` 的「明确的身份与归属语义」；`chapter-audio-generation`、`refine-chapter-audio-workbench`、`add-chapter-audio-redo-and-adoption` 在 `chapter-audio` 的各条（主规格由 2026-11-30 归档的变更写入）。
- 主规格更旧，应并入：`chapter-audio-workbench` 对 `continuous-source-reading`「连续且有界的原文阅读」「跨块原文选择」的改写。
- 其余未判断方向，涉及 `rewrite-agent-ag-ui`、`settings-as-route`、`unify-forms-theme-and-interactions`、`attribution-review-and-playback`、`restructure-character-center` 等。

`restructure-character-center` 对「一个助手调用领域能力」的 MODIFIED 块已于 2026-12-07 按第 5 步重建，见[该变更的任务表](../../../openspec/changes/restructure-character-center/tasks.md#8-增量对账2026-12-07)。

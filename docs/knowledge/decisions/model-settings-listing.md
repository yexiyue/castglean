# 模型设置与列表容量

日期：2026-11-11。状态：已实现，自动化与合成桌面浏览器验证；真实服务与原生窗口待验。

设置中直接用当前协议、地址及临时凭据查询，不要求先保存连接；已有连接可沿用系统凭据、替换或移除。查询不写入连接，失败保留草稿。连接编辑与列表分开显示，模型低频参数按需展开，测试仍分别保留真实结果。

服务商列表返回的容量不是统一契约。Rig 能解析部分 OpenAI 兼容服务与 Gemini 的容量；缺失时保持未知。新加入的模型可使用返回的上下文或输入上限作为可编辑窗口值；输出能力上限只展示，不自动写入请求参数。Gemini 的输入和输出限制分别定义，不能将两者相加当作已验证窗口。列表不代表模型测试通过。

验证：`llm::tests::listing` 覆盖三协议分页、失败保留与 Gemini 容量；`e2e/settings/llm-settings.spec.mjs` 使用合成 IPC 检查八组中英、亮暗与窗口尺寸，以及新建和已有凭据选择。真实厂商端点、真实凭据库和原生窗口仍需分别验收。实现见 [宿主查询](../../../src-tauri/src/llm/providers.rs)、[设置界面](../../../src/components/settings/llm-settings.tsx) 与 [规格](../../../openspec/specs/llm-connections/spec.md)。

## Magpie 档位（2026-11-11，已实现，可用档位自动化验证）

本机 Magpie `/v1/models` 的模型条目实际提供 `reasoning_levels` 和 `supported_reasoning_levels`：`antigravity/gemini-3.8-flash` 返回 low/medium/high，`codex/gpt-6.1-terra` 返回 low 至 ultra。Rig 列表归一化不保留这些字段；修复前 CastGlean 只对协议与精确模型 ID 查询内置能力目录，因此上述网关模型被误判为未知。Rig 0.46 的通用 Effort 不支持 ultra，不能只放开下拉框或把 ultra 静默映射成其他值。现已从 OpenAI 兼容列表读取明确声明的可编码档位，按协议、端点和模型身份保存；重新获取会更新已有模型，地址或凭据草稿变化清除旧声明，选中的档位失效时提示。运行租约冻结选择，`ultra` 暂不映射。自动化覆盖本地模拟列表、保存重读、请求编码及设置界面；真实 Magpie 模型推理和原生窗口仍待验。

用户决定暂不接入 `ultra`：当前任务使用低档即可，维持现有 Rig 支持范围，不为此维护补丁或专用编码路径。若未来实际任务需要更高档位，或 Rig 原生支持 `ultra`，再评估接入并验证真实请求。

## 连接保存回执（2026-11-14，进行中）

配置原子提交后还有凭据清理与回读，后续错误不能证明保存失败。宿主在提交后立即登记会话内操作回执；相同请求重放仅读取当前配置，复用身份但更改参数会冲突。回执只在进程内保存带随机盐的摘要，不保存凭据原文，数量上限 4096，重启后不可重放；前端在关闭窗口前提示未确认操作。读取连接列表不能验证密钥内容，也不能单独证明未知保存的结果。相关实现和验证边界见 [变更验收记录](../../../openspec/changes/unify-forms-theme-and-interactions/validation.md)。真实原生窗口与凭据库验收仍待完成。

## 供应商预设与分项诊断（2026-12-02）

预设随前端发布，按服务、套餐和地区填写草稿。当前列表优先使用账户端点返回的数据。Kimi Code 和百炼 Coding Plan 在列表为空或无法获取时列出少量文档候选，用户显式加入才进入草稿。自定义地址与协议仍可编辑。编程套餐有独立凭据及使用范围，例如百炼 Coding Plan 的额度面向交互式编程。源于 [CC Switch](https://ccswitch.io/) 与 [Magpie](https://github.com/yetone/magpie/blob/main/internal/provider/presets.go) 的交互参考，端点和候选以[官方 Kimi Code 文档](https://www.kimi.com/code/docs/en/kimi-code/models.html)、[百炼地址说明](https://help.aliyun.com/zh/model-studio/base-url)和 [Magpie 网关文档](https://usemagpie.ai/docs/integrate)等为准。

保存使用连接 UUID 打开对应详情，即使有同名连接也能准确定位。分项检测继续使用宿主结果与配置修订。用户点击停止时先阻断前端后续阶段，再向宿主取消当前阶段。历史结果在本轮未运行的步骤中单独标注，配置变更后按宿主修订展示过期状态。

场景见[规格](../../../openspec/changes/archive/2026-12-07-polish-llm-service-connections/specs/llm-connections/spec.md)和[浏览器夹具](../../../e2e/settings/llm-provider-diagnostics.spec.mjs)。夹具校验 UI 与宿主命令接线，包括中英、亮暗及 1024/720px 窗口。macOS 隔离开发窗口通过 Tauri MCP 验证打开服务连接、厂商选择、本机 Magpie 的默认地址和无密钥表单。真实厂商账户、套餐权限与其他原生平台待验。


## 模型选择与参数编辑（2026-12-02）

新连接在云服务预设的密钥输入完毕、本机 Magpie 被选中或首次保存自定义连接时获取列表。第一次拿到模型会按宿主 256 项上限去重并加入草稿。已保存连接和后续刷新由用户决定是否加入；超限、空列表和查询失败可在保存前处理。可滚动的模型选择器支持按名或 ID 搜索、跨筛选勾选及一次加入。已添加项只供识别，关闭选择器会丢弃当轮未应用的勾选。重新打开使用当前草稿的列表，主动刷新失败保留同一草稿的上次结果。地址、协议或凭据变化后重新获取。已保存模型的短列表统一显示名称、ID、默认和诊断摘要，展开后可测试或直达参数。编辑结束恢复到对应模型。

多选流程参考 [CC Switch 模型管理](https://ccswitch.io/en/docs?section=providers)，列表采用 [《Refactoring UI》](https://refactoringui.com/)的主次层级、分组间距和少边框做法。已通过 10 个相关浏览器回归、111 个前端单元测试和生产构建，在中英文、亮暗和 1024/720px 窗口核对。本次使用合成宿主响应验证新增的自动发现和批量添加，真实厂商与新版原生窗口另验。场景见[模型选择与诊断回归](../../../e2e/settings/llm-provider-diagnostics.spec.mjs)。

## 同页品牌标签与草稿（2026-12-02）

CastGlean 0.1.0-rc.12 的添加页使用 Base UI 单选标签。选中项留在预设区，连接表单紧接其下。地区和套餐沿用同品牌标识，搜索时保留已选项和自定义入口。品牌图标通过 `@lobehub/icons` 6.21.0 随应用打包，包含本机 Magpie。[Lobe Icons 指南](https://icons.lobehub.com/skills.md) · [许可](../../../public/licenses/lobe-icons.txt)

`ai-selector-react` 0.1.11 的 core 包也用 Lobe Icons，经 npm 镜像加载静态 SVG 1.77.0。CastGlean 的 React 组件在桌面端可离线渲染。[上游供应商定义](https://github.com/tombcato/ai-selector/blob/206f90fb4cdfff17b540d7c978921f4abb35796f/packages/core/src/providers.ts#L8)

草稿按预设 ID 放在当前添加流程的内存中。切换期间仍可发起其他预设的模型查询，先前请求的回包只能在请求标识仍有效时更新表单。已完成的获取结果会在切回时恢复。取消或保存完成清理新增草稿，选中项的持久化继续由宿主处理。[设计](../../../openspec/changes/archive/2026-12-07-polish-llm-service-connections/design.md)

浏览器夹具覆盖键盘切换、草稿恢复、查询迟到、取消、保存和品牌图标渲染，并检查中英、亮暗及 720/1024px 宽度。macOS 隔离原生窗口展示了全部 15 个品牌预设，DeepSeek 切换到 Anthropic 时更新密钥入口并保持设置路由。真实厂商账号待验。[回归](../../../e2e/settings/llm-provider-diagnostics.spec.mjs)

Vite 会对 `@lobehub/icons` 预打包。开发服务器处于已运行状态时，首次动态发现新包曾使图标的 React Hook 报错。明确预打包后，浏览器回归与 macOS 开发窗口均通过。pnpm 仍报告 `@lobehub/ui` 的传递依赖 `@emoji-mart/react` 未声明支持 React 19，品牌标签使用 SVG 组件。[Vite 配置](../../../vite.config.ts)

## 上线前审查补强（2026-12-02）

自定义连接需要填写目标地址后才允许发送密钥。空地址不会发起目录查询。更换地址、协议或密钥会失效旧目录和未经编辑的自动添加项，保留手动添加和已修改的行。退出设置关闭模型弹窗，连接草稿继续留在当前会话。

目录里的模型 ID 及显示名使用与连接配置一致的文本边界。配置文件在原子替换前验证 4 MiB 上限，防止批量添加后写出宿主无法回读的文件。诊断停止先于任务登记时，由宿主按请求 ID 保留有界记录。浏览器使用合成宿主，Rust 目录和诊断测试使用本地 HTTP 夹具。[服务连接规格](../../../openspec/changes/archive/2026-12-07-polish-llm-service-connections/specs/llm-connections/spec.md)

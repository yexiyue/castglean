# Lingui 宏只认本作用域解构出的 t

日期：2026-12-21 · 适用：Lingui 6.11（`@lingui/babel-plugin-lingui-macro`、`@lingui/cli`）· 关联：`src/components/voices/voice-transfer-tasks.tsx`

## 触发条件

组件里调用模块级辅助函数，并把 `useLingui()` 解构出的 `t` 作为参数传入（`receiptTitle(receipt, t)`），字符串在辅助函数里用 ``t`…` `` 书写。

## 现象

`pnpm i18n:extract` 正常结束、不报错，但新文案没有进 `.po`：三条新提示的标题都不在目录里，英文界面会显示中文原文。

## 原因

``t`…` `` 是宏。编译期由宏插件把它改写成带消息 ID 的 `i18n._(…)`，提取器按同一规则识别；能否改写取决于同一个作用域里 `const { t } = useLingui()` 的解构绑定。作为参数传进来的 `t` 只是普通标识符，插件原样保留，提取器看不到。

## 处理方式

1. 组件外的文案（模块级常量、辅助函数的返回值）用 `msg({ message, comment })` 描述符，渲染时 `t(descriptor, values)`。仓库里已有七十多处这种写法，例如 [`llm-model-probe-row.tsx`](../../../src/components/settings/llm-model-probe-row.tsx)。
2. 文案不多时直接在组件内写 ``t`…` ``。本轮把三种提示标题写进 `VoiceTransferTasks` 的 `useEffect`，辅助函数随之删除。
3. 新增文案后看一眼提取输出的缺失计数：新文案应当出现在缺失里；「缺失 0」而文案没进目录，就是没被提取。

## 验证证据

参数传入的写法提取后，目录里没有新提示标题；改到组件内后重新提取报 11 条缺失（含同轮其他新增文案），补齐英文后缺失为 0，`pnpm build` 的目录编译通过，中文浏览器回归读到提示文字。规则已写入[工程约定](../../engineering.md#前端约定)。

## 未验证边界

没有看参数传入时 `t` 收到模板字符串数组的运行时表现，问题在提取阶段就修掉了。英文提示文字只核对了目录与构建，没有在浏览器里读过。

# CastGlean 反馈分诊与私有草稿

在仓库根目录启动 Codex，使用项目技能 [castglean-support](../.agents/skills/castglean-support/SKILL.md)。可以这样调用。

- `$castglean-support 列出待处理的桌面反馈，只看队列。`
- `$castglean-support 查询超过 24 小时未公开回复的工单。`
- `$castglean-support 为 7 号工单分类，拟一份团队私有回复草稿，先给我审核。`

如果当前会话没有发现新技能，直接指定上面的 SKILL.md。将 7 换成已授权的工单编号。只有获得该稿的写入授权后，才使用下面的 note 步骤。脚本不发送公开回复，不改变标签、状态、优先级或指派。分类与优先级写在私有备注中。公开回复由运营人员在 Support 后台另行决定和发送。

## 准备

使用已有 Node.js 和授权的 [PostHog CLI](https://posthog.com/docs/cli)。工具固定美国区 CastGlean 项目 844644 和 widget 渠道。查询需 `ticket:read`，保存私有备注另需 `ticket:write`。不要把密钥交给 Codex 或写在命令行。权限不足时保留预览，由管理员处理。工具不登录、不申请授权、不调用外部模型。改动协议后先在内部测试工单上核验。

## 查询和起草

```sh
node scripts/support-triage.mjs list
node scripts/support-triage.mjs overdue 24
node scripts/support-triage.mjs prepare 7
```

- `list` 只展示未解决工单的编号和状态（new、open、pending、on_hold），其中可能包含等待用户回复的工单。
- `overdue` 在本机分页扫描这些工单的对话，只展示仍待团队回复且达到阈值的编号、状态和等待分钟数。默认 24 小时，可传正数。起点是上次公开回复后首条用户消息，追问不重置计时，私有备注与 AI 草稿不算回复。这是本地查询，每小时提醒由线上 SQL 告警负责，首次响应期限由工作流设置。
- `prepare` 只查指定工单。它在本机提取待答消息的固定关键词信号、语言猜测、建议类别与优先级，生成绑定项目、工单和最新用户消息的 `revision`。已处理返回 `already-noted`。Codex 仅依据这些信号撰写草稿。分类可能误判，信息不足时优先询问复现步骤。不要把工单正文、身份、日志或截图粘贴进会话。
- 列表接口也会返回消息摘要。脚本在内存中处理响应，屏蔽 hog 原始输出和错误，不把消息、作者、附件、会话凭据或文件路径传给模型。仅在列表中找到唯一精确匹配的工单编号时继续，避开可能清除团队未读的详情接口。禁止使用调试转储。

## 审核与保存

示例为合成稿。用实际 revision 替换占位符。只传以下四个字段。可选类别为 privacy、bug、feature、question、other，优先级为 critical、high、medium、low。正文用简短中英文纯文本，不含链接、个人信息或敏感值。脚本的格式检查无法替代人工脱敏。

```sh
node scripts/support-triage.mjs preview 7 <<'JSON'
{"revision":"REVISION","category":"bug","priority":"high","draft":"很抱歉影响了收听。请问是在开始播放时还是切换章节时闪退？"}
JSON
```

核对输出的编号和完整备注。仅在审核通过并明确授权保存私有备注后，用预览返回的 approval 替换 APPROVAL。保持 JSON 与上一条完全一致。approval 只校验内容和工单快照，不能代替人工授权。

```sh
node scripts/support-triage.mjs note 7 APPROVAL <<'JSON'
{"revision":"REVISION","category":"bug","priority":"high","draft":"很抱歉影响了收听。请问是在开始播放时还是切换章节时闪退？"}
JSON
```

写前重新查单与查重，核对状态、消息、稿件和审批摘要。通过 hog 的 `--dry-run` 确认 `is_private: true` 及目标、正文均未变化后，才提交一次。仅当回执和同一工单回读的私有备注类型、ID 和内容都匹配时返回 `verified-private-note`。私有备注仍需人工审核才能作为公开答复使用。

## 不确定时只查不重发

```sh
node scripts/support-triage.mjs check 7 REVISION
```

`private-note-found` 表明指定标记在该工单的内部备注中。即使有新追问或工单已解决也可以查。`not-found` 不证明写入失败。超时、权限错误、回执异常时不要重发。先在 Support 中人工核对该标记和备注内容。每次写前原子创建空目录 `~/.castglean-support/REVISION`，仅保留摘要用作本机防重记录。确认从未写入且无请求在途后，运营人员才可手动移除对应空目录并重新审核。跨机器没有分布式锁，最后一次读取和提交之间仍可能发生并发变更。同一工单请由一名运营人员处理。

## 验证与依据

```sh
pnpm exec vitest run tests/unit/support-triage.test.mjs
node scripts/support-triage.mjs --help
```

定向测试使用虚构数据与隔离的假 hog。本机 hog 1.3.4 的公开目录和合成参数 dry-run 覆盖列表、按编号过滤、消息分页和私有备注。该版本目录中创建备注使用 `conversations-tickets-reply-create`，省略私有标志会公开发送。参考 [Support 文档](https://posthog.com/docs/support)、[官方工具定义](https://github.com/PostHog/posthog/blob/master/products/conversations/mcp/tools.yaml)及[工单和消息接口](https://github.com/PostHog/posthog/blob/master/products/conversations/backend/api/tickets.py)。

线上联调需核对实际权限、列表与线程的字段、测试工单回读、二次执行不重复、客户端看不到私有备注、定时提醒与等待口径一致。不要拿真实用户工单做写入验证。

2026-12-27 已用[内部工单验证](../openspec/changes/operate-desktop-posthog/validation.md#客服联调)私有备注与防重。

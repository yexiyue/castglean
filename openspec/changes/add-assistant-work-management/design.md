计划由模型显式更新并由宿主校验。主计划随会话恢复，子计划与产物从所属工具的成功回执投影。会话选择器读取待回答的中断及运行事实。

队列由 SQLite 保存。每次修改核对版本，消息保留原章节与模型绑定。启动下一轮与移除队首共用事务。当前运行和未处理的审批阻止发送，失败或取消后可手动继续。界面根据宿主结果刷新。

计划按模型提交的顺序展示，弹出清单时滚到当前项。会话切换器优先列出待回答和待审批的会话。子任务完成后从本任务的工具回执解析产物标识，复用工作台的章节分析、分章、选角和音频入口。[ZCode 计划与进度](https://github.com/zai-org/ZCode/blob/82a618d4/packages/ui/src/v4/ConversationStatusPanel.tsx) · [ZCode 消息队列](https://github.com/zai-org/ZCode/blob/82a618d4/packages/ui/src/v4/ConversationQueuePanel.tsx)

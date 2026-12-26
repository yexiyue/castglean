## Why

分析资源沿用语音下载链，但向导将其放在在线连接下，还预告本地 LLM，容易误解下载配置的范围。

## What Changes

合并本地资源列表，单列在线 LLM，统一跳步保存与完成摘要。移除推荐过滤与本地大模型占位。

## Capabilities

### Modified Capabilities

- `first-run-onboarding`：桌面初始化向导中的资源分组与跳转。

## Impact

前端向导、翻译和步骤事件名称。宿主接口与存储格式不变。

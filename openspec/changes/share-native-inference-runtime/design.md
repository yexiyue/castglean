## Context
宿主是独立 Cargo 根，补丁来源必须显式固定。多个消费者并发加载时不能分别初始化 ORT。
## Goals / Non-Goals
只共享运行环境，不共享推理实例或跨线程传递音色状态。
## Decisions
统一使用 talechime-ort 的会话构建器，线程设置由使用方决定。音色说明按当前词表 revision 获取；实测偏好只对当时版本生效。
## Risks / Trade-offs
尚未接收新版本试听数据时，历史偏好不会用于自动优选。通过重新验收增加对应版本的证据。

# Tauri 2 拖放导入链路与事件模拟

日期：2026-11-14；适用：Tauri 2（@tauri-apps/api 2.x）、macOS 15（其他平台未实测）。

## 结论

- 文件拖放用 `getCurrentWebview().onDragDropEvent()`（`src/hooks/use-drag-import.ts`），底层注册 `tauri://drag-enter|over|drop|leave` 四个监听；`dragDropEnabled` 默认开启即可用，不要关闭（关闭则 Tauri 事件不触发，Windows 上才轮到 HTML5 drop）。webview 内部的 HTML5 onDrop（如音轨段内拖拽）与 OS 文件拖放互不影响。
- 宿主侧路径校验集中在 `Selections::select`（`src-tauri/src/novel_import/selection.rs`）；对话框与拖放两条入口收敛到 `select_many`（整批回滚，不留部分选择）。新入口直接复用，不要另写校验。
- e2e 模拟：`tests/helpers/desktop-fixture.tsx` 的 `mockIPC(cb, { shouldMockEvents: true })` 启用官方 mocks 的事件分发，`window.fixture.fireDragEvent(type, paths)` 用 `emit('tauri://drag-…')` 直达监听器，payload 保持对象形状。
- tauri-mcp 的 `ipc-emit-event` 会把 `--payload` 按**字符串**发出（双重序列化）：`onDragDropEvent` 内部 `new PhysicalPosition(payload.position)` 拿到 undefined 抛错、监听器静默不走。真实窗口验收要在 webview 内用 `window.__TAURI__.event.emit(事件名, 对象)` 发射。

**Why**：拖放事件的 position/paths 在库封装层被解构，payload 形状错误不会报错到调用方，只会表现为「事件发了但 UI 没反应」；两条模拟路径（fixture/tauri-mcp）的序列化行为不同，混用排查成本高。

**How to apply**：新增拖放类功能时先决定接收范围（本项目为全窗口接收，无需坐标换算）；宿主命令复用 `select_many`；e2e 用 `fireDragEvent`；真实验收用 webview 内 emit 对象 payload。相关规格：`openspec/changes/archive/2026-11-19-import-drop-entry`（拖放导入入口）。

## 2026-12-08 补充：原生拖放下没有现成的拖放组件

导入改为独立页面（[决定记录](../decisions/import-as-page.md)）时调研过能否直接用现成的文件上传或拖放组件，结论是不能，原因在拖放机制本身：

- `dragDropEnabled` 默认开启时，文件的 HTML5 拖放事件到不了 WebView，依赖 `onDrop`、`onDragOver` 的组件在 Tauri 窗口里收不到文件。[react-dropzone 的 Tauri 指南](https://react-dropzone.js.org/guide/tauri)给的两条路：关闭 `dragDropEnabled`，组件照常工作，但只有沙盒 `File`、没有路径；或保留原生事件，组件只负责点击选择与外观。
- 官方 shadcn 注册表（`base-nova`）没有 file-upload / dropzone；`@base-ui/react` 1.9.0 没有文件上传 hook；[DiceUI](https://diceui.com/docs/components/base/file-upload)、[ReUI](https://reui.io/docs/components/base/file-upload) 的 file-upload 都建立在 HTML5 拖放和隐藏 input 上，没有「外部驱动拖入态」或「外部文件源」的接口。

本项目的做法：保留原生整窗接收，拖放区（`src/components/projects/import-dropzone.tsx`）只是「说明能力 + 提供按钮」的外观层，不做指针命中检测；拖入态由 `useDragImport` 的 enter / leave 驱动全窗口提示；文件行用官方 `Item` 拼出。以后再做拖放类界面时先决定要不要路径：要路径就不能依赖 HTML5 拖放组件。

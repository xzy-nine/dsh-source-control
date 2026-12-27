# Agent Note: 调试信息测试实时推送与界面文案规范

Status: implemented

## Problem

设置页「调试信息」原先在打开时读一次快照，另有手动刷新。宿主运行态计数随子进程起止、只读并发占用、操作起止、工作区扫描与缓存变化，旧实现没有为这些计数变化发通知，页面只能拍快照，用户无法实时看到在跑操作与并发占用。界面字典也混入了日志专用模板与内部细节，插件简介写成了功能清单。

## Decision

调试信息走事件驱动的实时订阅：

- Host 的 `src/source-control/runtime/debug-events.ts` 以 200 ms 合并窗口通知订阅方；运行态计数变化点（子进程起止、只读闸门占用与排队、在跑操作起止、监视登记与工作区仓库列表变化、缓存占用与失效、被拒绝仓库登记）调用 `notifyDebugChanged()`。
- `SourceControlRemote.watchDebug` 是 `@Remote({ mode: 'stream' })` 流：连上先推当前 `debugSnapshot()`，此后每次通知推一帧完整快照；一元 `debugInfo` 保留兼容。`DebugChildren` 增加 `longestSince`（最早在跑子进程启动的 Unix 毫秒），客户端据此本地计时，不要求宿主定时推送。
- Client 的 `subscribeDebugInfo` 经该流接收快照；`DebugTab` 仅在页签挂载（可见）且页面未隐藏时订阅，切走页签或页面隐藏即退订，失败后提供重试。去掉手动刷新按钮；「最长耗时」由客户端本地时钟每秒重算。

界面文案只写在 `locale/zh.json` 与 `locale/en.json`，日志专用文本用源码内普通模板字面量、不进字典；0.4 新增说明、调试页说明、规则 placeholder、重复键与标点按精简规则改写。插件简介（`meta.description`）改为一句说明主体，打开入口与数据去向保留在 README。

## Alternatives considered

**每次打开页面即轮询 `debugInfo`。** 否决：持续 RPC 与重渲染，且变化时才有意义的运行态计数在空闲时也耗请求。

**保留手动刷新，只在界面写明快照语义。** 否决：在跑操作与并发占用本可随事件即时反映，用户需手动反复刷新。

**宿主每秒定时推快照以驱动「最长耗时」。** 否决：无变化时仍推帧；只推 `longestSince`，由客户端本地时钟计算展示值。

**删除 WebSocket/SSE 事件流以外的传输，另起推送通道。** 否决：沿用已有 `@Remote({ mode: 'stream' })` 形态，与 `commit` 同构，不新增传输层。

## Consequences

运行态变化会在 200 ms 合并窗口内推送完整快照，页面期间无轮询；空闲时无帧。`DebugInfoFrame` 与生成产物 `lib/typert.*` 随构建更新，测试补充通知合并、退订、快照字段与客户端解析。

## Testing

- `test/source-control/api/debug-events.test.mjs`：窗口内多次通知合并一次、退订后不触发、快照包含 `longestSince`。
- `test/client/api/debug.test.mjs`：实时帧载荷收窄与缺省默认值。
- `test/shared/locale.test.mjs`：中英键集合、占位符、英文不含 CJK、简介为单行纯文本。
- `pnpm lint`、`pnpm run typecheck`、`pnpm test`、`pnpm run test:docs`、`git diff --check`。

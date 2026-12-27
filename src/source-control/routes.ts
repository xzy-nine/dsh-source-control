/**
 * dsh-source-control 宿主接入面的入口：命令分派、AI 提交信息与事件流路由。
 *
 * 一元命令经 ./remote-service.ts 的 @Remote 注册暴露；分派在 `routes/dispatch.ts`，AI 提交信息在
 * `routes/ai.ts`，宿主事件旁听在 `routes/tool-events.ts`，接入面登记在 `routes/register.ts`。
 */
export { handleApi } from './routes/dispatch.js';
export { collectAiModels, generateAiCommit } from './routes/ai.js';
export { debugSnapshot } from './api/debug-info.js';
export { onDebugChanged } from './runtime/debug-events.js';
export { asToolEvents } from './routes/tool-events.js';
export type { ToolEventMap, ToolEventsLike } from './routes/tool-events.js';
export { EVENTS_PATH, registerGgRoutes } from './routes/register.js';
export type { GgFetchRoute, GgRouteContext, RoutePolicy } from './routes/register.js';

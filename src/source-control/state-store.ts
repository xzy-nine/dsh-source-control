/**
 * 宿主侧持久化的入口：状态文档存进 DSH 的 storage domain（`ctx.storageDomain`）。
 *
 * 文档按类型分区（设置、布局、引用筛选、工作区、草稿）。持久化的归属维度是**工作区与仓库**，
 * 不是对话：`workspaces[normCwd]` 一个键承载该工作区根的选中仓库、展开集合、已知仓库位置与
 * 更新时刻，同一工作区下的多个会话共享同一份树状态。浏览器端不承担持久化。
 *
 * 域生命周期在 `state/document.ts`，类型化读写与浏览器来源键合并在 `state/accessors.ts`，
 * 文档形状在 `state/shapes.ts`，版本迁移在 `state/migrate.ts`。
 */
export {
	closeStateStore, flushState, openStateStore, resetStateCache, stateDomainFailure, stateDomainReady,
} from './state/document.js';
export { coerceLayout, coerceRefFilters, normalizePath } from './state/shapes.js';
export type { CachedRepoLocation, PanelLayout, RefFilterMap, WorkspaceState } from './state/shapes.js';
export { migrateV1ToV3, migrateV2ToV3 } from './state/migrate.js';
export type { SessionCwdResolver } from './state/session-cwd.js';
export {
	clearDraft, listRepoLocationWorkspaces, mergeLegacyEntries, pruneWorkspaces, readDraft, readLayout,
	readRepoLocations, readSnapshot, readWorkspace, writeDraft, writeLayout, writeRefFilters,
	writeRepoLocations, writeSettings, writeWorkspace,
} from './state/accessors.js';

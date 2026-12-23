/**
 * 宿主侧状态读写，以及浏览器旧存储数据的迁移。
 *
 * 持久化统一落在宿主（见 source-control/state-store.ts）；本模块是客户端入口，首次连接时把浏览器
 * localStorage / sessionStorage 里的旧存储数据搬到宿主类型化分区，搬完清掉浏览器那一份即幂等。
 * 提交信息草稿是会话级数据，不经本模块迁移。
 */
import { callApi } from './http.ts';
import { storageKeys } from '../shared/storage-keys.ts';
import type { PanelLayout } from '../../shared/panel-layout.ts';
export type { PanelLayout } from '../../shared/panel-layout.ts';

/** 面板布局快照：与宿主持久化共用同一形状。 */
export type PanelLayoutSnapshot = PanelLayout;

/** 一个工作区的聚合状态快照。 */
export interface WorkspaceSnapshotState {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly repos: ReadonlyArray<{ readonly path: string; readonly name: string }>;
	readonly updatedAt: number;
}

/** 宿主状态快照：设置、布局、引用筛选与工作区。 */
export interface StateSnapshot {
	readonly settings: Record<string, unknown> | null;
	readonly layout: PanelLayoutSnapshot | null;
	readonly refFilters: Record<string, 'all' | string[]>;
	readonly workspaces: Record<string, WorkspaceSnapshotState>;
}

/** 空快照。 */
export const EMPTY_SNAPSHOT: StateSnapshot = { settings: null, layout: null, refFilters: {}, workspaces: {} };

/**
 * 读取宿主状态快照。
 *
 * @param cwd - 会话工作区路径。
 * @param signal - 取消信号。
 * @returns 快照。
 */
export async function readState(cwd: string, signal?: AbortSignal): Promise<StateSnapshot> {
	const payload = await callApi(cwd, { command: 'readState' }, signal);
	if (typeof payload !== 'object') return EMPTY_SNAPSHOT;
	return {
		settings: payload.settings !== null && typeof payload.settings === 'object' ? payload.settings as Record<string, unknown> : null,
		layout: payload.layout !== null && typeof payload.layout === 'object' ? payload.layout as PanelLayoutSnapshot : null,
		refFilters: payload.refFilters !== null && typeof payload.refFilters === 'object' ? payload.refFilters as Record<string, 'all' | string[]> : {},
		workspaces: payload.workspaces !== null && typeof payload.workspaces === 'object' ? payload.workspaces as Record<string, WorkspaceSnapshotState> : {},
	};
}

/**
 * 写入设置。
 *
 * @param cwd - 会话工作区路径。
 * @param settings - 设置对象；null 清除。
 * @returns 无。
 */
export async function writeSettings(cwd: string, settings: Record<string, unknown> | null): Promise<void> {
	await callApi(cwd, { command: 'writeSettings', settings });
}

/**
 * 写入布局。
 *
 * @param cwd - 会话工作区路径。
 * @param layout - 布局对象；null 清除。
 * @returns 无。
 */
export async function writeLayout(cwd: string, layout: PanelLayoutSnapshot | null): Promise<void> {
	await callApi(cwd, { command: 'writeLayout', layout });
}

/**
 * 写入引用筛选表。
 *
 * @param cwd - 会话工作区路径。
 * @param refFilters - 筛选表。
 * @returns 无。
 */
export async function writeRefFilters(cwd: string, refFilters: Record<string, 'all' | string[]>): Promise<void> {
	await callApi(cwd, { command: 'writeRefFilters', refFilters });
}

/**
 * 写入一个工作区的选中与展开状态。
 *
 * @param cwd - 会话工作区路径，仅作请求的 repo 传参。
 * @param workspaceCwd - 目标工作区根路径；持久化以此分键。
 * @param partial - 待合并的部分状态。
 * @returns 无。
 */
export async function writeWorkspace(cwd: string, workspaceCwd: string, partial: { selectedRepo?: string | null; expandedRepos?: string[] }): Promise<void> {
	const msg: Record<string, unknown> = { command: 'writeWorkspace', cwd: workspaceCwd };
	if (partial.selectedRepo !== undefined) msg.selectedRepo = partial.selectedRepo;
	if (partial.expandedRepos !== undefined) msg.expandedRepos = partial.expandedRepos;
	await callApi(cwd, msg);
}

/**
 * 读取宿主里的提交信息草稿。
 *
 * @param cwd - 会话工作区路径。
 * @param repoPath - 仓库路径。
 * @returns 草稿文本；无草稿时返回 null。
 */
export async function takePersistedDraft(cwd: string, repoPath: string): Promise<string | null> {
	const payload = await callApi(cwd, { command: 'readDraft', repoPath });
	const draft = (payload as { draft?: unknown }).draft;
	return typeof draft === 'string' && draft !== '' ? draft : null;
}

/**
 * 写入或清除宿主里的提交信息草稿。
 *
 * @param cwd - 会话工作区路径。
 * @param repoPath - 仓库路径。
 * @param draft - 草稿文本；空串表示清除。
 * @returns 无。
 */
export async function writeDraft(cwd: string, repoPath: string, draft: string, ifAbsent = false): Promise<void> {
	const msg: Record<string, unknown> = { command: 'writeDraft', repoPath, draft };
	if (ifAbsent) msg.ifAbsent = true;
	await callApi(cwd, msg);
}

/**
 * 删除宿主里的一个提交信息草稿。
 *
 * @param cwd - 会话工作区路径。
 * @param repoPath - 仓库路径。
 * @returns 无。
 */
export async function clearPersistedDraft(cwd: string, repoPath: string): Promise<void> {
	await callApi(cwd, { command: 'clearDraft', repoPath });
}

/**
 * 读取某个工作区的仓库位置缓存。
 *
 * @param cwd - 工作区根路径。
 * @returns 仓库位置。
 */
export async function readRepoLocations(cwd: string): Promise<Array<{ path: string; name: string }>> {
	const payload = await callApi(cwd, { command: 'readRepoLocations' });
	const repos = Array.isArray((payload as { repos?: unknown }).repos) ? (payload as { repos: unknown[] }).repos : [];
	return repos.filter((item): item is { path: string; name: string } =>
		item !== null && typeof item === 'object'
		&& typeof (item as { path?: unknown }).path === 'string'
		&& typeof (item as { name?: unknown }).name === 'string');
}

/**
 * 写入某个工作区的仓库位置缓存。
 *
 * @param cwd - 工作区根路径。
 * @param repos - 顶层仓库位置。
 * @returns 无。
 */
export async function writeRepoLocations(cwd: string, repos: ReadonlyArray<{ path: string; name: string }>): Promise<void> {
	await callApi(cwd, { command: 'writeRepoLocations', repos });
}

/**
 * 浏览器旧存储键的前缀，这些键需要搬到宿主。
 */
const LEGACY_PREFIX = 'dsh-source-control-';
const LEGACY_MIGRATED_KEY = 'dsh-source-control-migrated';

/**
 * 把浏览器里的旧存储数据搬到宿主。
 *
 * 设置、布局与引用筛选的旧存储数据收在 localStorage / sessionStorage 里，由本模块搬进宿主分区。
 * 客户端只负责收集这些键原样发给宿主，分类与合并由宿主 `mergeLegacyEntries` 统一完成——浏览器不
 * 持久化，也不承担格式转换。提交信息草稿由 `store/storage.ts` 的 migrateLegacyDrafts 转入宿主。
 * 清掉浏览器那一份后迁移即幂等。
 *
 * 浏览器存储只在这一个函数里被读取，且只为搬迁旧存储键。
 *
 * @param cwd - 会话工作区路径。
 * @returns 无。
 */
export async function migrateLegacyState(cwd: string): Promise<void> {
	if (typeof localStorage === 'undefined') return;
	try {
		const entries: Record<string, unknown> = {};
		const keys: string[] = [];
		for (const store of [localStorage, sessionStorage]) {
			for (const key of storageKeys(store)) {
				if (!key.startsWith(LEGACY_PREFIX)) continue;
				if (key === LEGACY_MIGRATED_KEY) continue;
				if (key in entries) continue;
				const raw = store.getItem(key);
				if (raw === null) continue;
				try { entries[key] = JSON.parse(raw) as unknown; } catch { entries[key] = raw; }
				keys.push(key);
			}
		}
		if (keys.length === 0) return;
		await callApi(cwd, { command: 'mergeLegacyEntries', entries });
		// 搬完清掉浏览器里那一份：此后宿主是唯一数据源。
		for (const key of keys) {
			try { localStorage.removeItem(key); sessionStorage.removeItem(key); } catch { /* 忽略 */ }
		}
	} catch {
		/* 迁移失败不打断面板；下次进入重试 */
	}
}

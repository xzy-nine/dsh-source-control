/**
 * 状态文档的类型化读写：设置、布局、引用筛选、工作区、仓库位置与草稿。
 */
import type { CachedRepoLocation, DocumentParts, PanelLayout, RefFilterMap, WorkspaceState } from './shapes.js';
import type { StateDocument } from './shapes.js';
import { coerceRefFilters, normalizePath } from './shapes.js';
import { load, save } from './document.js';
import { classifyEntries, mergeDrafts, workspacesFromSessions } from './migrate.js';
import { resolveSessionCwd } from './session-cwd.js';
import type { SessionCwdResolver } from './session-cwd.js';

/** 归一化非空路径键；空键时返回 null（调用方的空操作判据）。 */
function keyOrNull(path: string): string | null {
	const key = normalizePath(path);
	return key === '' ? null : key;
}

/** 草稿写回：空表记 null。 */
function saveDrafts(current: StateDocument, commitMessages: Record<string, string>): Promise<string | null> {
	const drafts = Object.keys(commitMessages).length > 0 ? { commitMessages } : null;
	return save({ ...current, drafts });
}

/** 工作区清理：超过该毫秒数未更新的工作区视为过期。 */
const WORKSPACE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 工作区清理：保留的条数上限，超出按 updatedAt 升序删最旧。 */
const WORKSPACE_CAP = 200;

/**
 * 把一组平铺 entries 合并到当前文档。
 *
 * 浏览器来源键迁移用：客户端把 localStorage / sessionStorage 里的来源键原样收集后一次性发给宿主，
 * 由宿主分类并合并到对应分区。已有值保留，来源键分类出的值覆盖（浏览器是更近的数据源）。这些键里
 * 按会话的选中与展开经 resolveCwd 折进工作区；无法还原工作区的条目丢弃。
 *
 * @param entries - 平铺 entries。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 无。
 */
export function mergeLegacyEntries(entries: Record<string, unknown>, resolveCwd: SessionCwdResolver = resolveSessionCwd): Promise<string | null> {
	const current = load();
	const now = Date.now();
	const classified = classifyEntries(entries, now);
	const workspaces = workspacesFromSessions({ sessions: classified.sessions, reposByKey: {}, existing: current.workspaces, stampedAt: now, resolveCwd });
	const drafts = mergeDrafts(current.drafts, classified.drafts);
	return save({
		...current,
		settings: classified.settings ?? current.settings,
		layout: classified.layout ?? current.layout,
		refFilters: { ...current.refFilters, ...classified.refFilters },
		workspaces,
		drafts,
	});
}

/**
 * 写入设置。
 *
 * @param settings - 设置对象；null 清除。
 * @returns 无。
 */
export function writeSettings(settings: Record<string, unknown> | null): Promise<string | null> {
	return save({ ...load(), settings });
}

/**
 * 读取布局。
 *
 * @returns 布局；无时为 null。
 */
export function readLayout(): PanelLayout | null {
	return load().layout;
}

/**
 * 写入布局。
 *
 * @param layout - 布局对象；null 清除。
 * @returns 无。
 */
export function writeLayout(layout: PanelLayout | null): Promise<string | null> {
	return save({ ...load(), layout });
}

/**
 * 写入引用筛选表。
 *
 * @param refFilters - 筛选表。
 * @returns 无。
 */
export function writeRefFilters(refFilters: RefFilterMap): Promise<string | null> {
	return save({ ...load(), refFilters: coerceRefFilters(refFilters) });
}

/**
 * 读取一个工作区的聚合状态。
 *
 * @param cwd - 工作区根路径。
 * @returns 工作区状态；无时为 null。
 */
export function readWorkspace(cwd: string): WorkspaceState | null {
	const key = keyOrNull(cwd);
	if (key === null) return null;
	const workspaces = load().workspaces;
	return Object.prototype.hasOwnProperty.call(workspaces, key) ? workspaces[key] : null;
}

/**
 * 写入一个工作区的选中与展开；合并到既有条目并刷 updatedAt。
 *
 * selectedRepo 或 expandedRepos 未给时保留原值；仓库位置一并保留。两者都空且已有仓库位置时
 * 保留该工作区（位置缓存仍有效），否则删除。
 *
 * @param cwd - 工作区根路径。
 * @param partial - 待合并的部分状态。
 * @returns 无。
 */
export function writeWorkspace(cwd: string, partial: Partial<Pick<WorkspaceState, 'selectedRepo' | 'expandedRepos'>> & { readonly repos?: readonly CachedRepoLocation[] }): Promise<string | null> {
	const key = keyOrNull(cwd);
	if (key === null) return Promise.resolve(null);
	const current = load();
	const prev = Object.prototype.hasOwnProperty.call(current.workspaces, key) ? current.workspaces[key] : undefined;
	const selectedRepo = partial.selectedRepo !== undefined ? (partial.selectedRepo === null ? null : normalizePath(partial.selectedRepo)) : prev?.selectedRepo ?? null;
	const expandedRepos = partial.expandedRepos !== undefined ? partial.expandedRepos.map(normalizePath) : prev?.expandedRepos ?? [];
	const repos = partial.repos !== undefined ? partial.repos.map((repo) => ({ path: repo.path, name: repo.name })) : prev?.repos ?? [];
	const workspaces = { ...current.workspaces };
	if (selectedRepo === null && expandedRepos.length === 0 && repos.length === 0) {
		Reflect.deleteProperty(workspaces, key);
	} else {
		workspaces[key] = { selectedRepo, expandedRepos, repos, updatedAt: Date.now() };
	}
	return save({ ...current, workspaces });
}

/**
 * 清理过期与超量工作区。
 *
 * 删 updatedAt 早于 maxAgeMs 的工作区；剩余超过 cap 时按 updatedAt 升序删最旧至 cap。
 *
 * @param maxAgeMs - 工作区最大存活毫秒数。
 * @param cap - 保留条数上限。
 * @returns 无。
 */
export function pruneWorkspaces(maxAgeMs: number = WORKSPACE_MAX_AGE_MS, cap: number = WORKSPACE_CAP): Promise<string | null> {
	const current = load();
	const cutoff = Date.now() - maxAgeMs;
	const entries = Object.entries(current.workspaces)
		.filter(([, ws]) => ws.updatedAt >= cutoff);
	if (entries.length > cap) {
		entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
		entries.splice(0, entries.length - cap);
	}
	const workspaces: Record<string, WorkspaceState> = {};
	for (const [key, ws] of entries) workspaces[key] = ws;
	if (Object.keys(workspaces).length === Object.keys(current.workspaces).length) return Promise.resolve(null);
	return save({ ...current, workspaces });
}

/**
 * 读取一个工作区的仓库位置缓存。
 *
 * @param cwd - 工作区根路径。
 * @returns 缓存的仓库位置；无缓存时为空数组。
 */
export function readRepoLocations(cwd: string): CachedRepoLocation[] {
	const ws = readWorkspace(cwd);
	return ws === null ? [] : [...ws.repos];
}

/**
 * 写入一个工作区的仓库位置缓存。
 *
 * @param cwd - 工作区根路径。
 * @param repos - 顶层仓库位置。
 * @returns 无。
 */
export function writeRepoLocations(cwd: string, repos: readonly CachedRepoLocation[]): Promise<string | null> {
	return writeWorkspace(cwd, { repos });
}

/**
 * 列出已缓存仓库位置的工作区根路径。
 *
 * @returns 归一化工作区键；无缓存时为空数组。
 */
export function listRepoLocationWorkspaces(): string[] {
	const out: string[] = [];
	for (const [key, ws] of Object.entries(load().workspaces)) {
		if (ws.repos.length > 0) out.push(key);
	}
	return out;
}

/**
 * 读取一个仓库的遗留提交信息草稿。
 *
 * @param repoPath - 仓库路径。
 * @returns 草稿文本；无时为 null。
 */
export function readDraft(repoPath: string): string | null {
	const drafts = load().drafts;
	if (drafts === null) return null;
	const value = drafts.commitMessages[normalizePath(repoPath)];
	return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * 写入或清除一个仓库的提交信息草稿。
 *
 * 文本为空串时删除该仓库的草稿条目；其余写入按归一化路径分键。
 *
 * @param repoPath - 仓库根路径。
 * @param text - 草稿文本；空串表示清除。
 * @returns 无。
 */
export function writeDraft(repoPath: string, text: string, ifAbsent = false): Promise<string | null> {
	const key = keyOrNull(repoPath);
	const current = key === null ? null : load();
	if (current === null || key === null) return Promise.resolve(null);
	const commitMessages: Record<string, string> = { ...(current.drafts?.commitMessages ?? {}) };
	if (ifAbsent && typeof commitMessages[key] === 'string' && commitMessages[key] !== '') return Promise.resolve(null);
	if (text === '') Reflect.deleteProperty(commitMessages, key);
	else commitMessages[key] = text;
	return saveDrafts(current, commitMessages);
}

/**
 * 删除一个仓库的遗留提交信息草稿。
 *
 * @param repoPath - 仓库路径。
 * @returns 无。
 */
export function clearDraft(repoPath: string): Promise<string | null> {
	const current = load();
	if (current.drafts === null) return Promise.resolve(null);
	const commitMessages = { ...current.drafts.commitMessages };
	Reflect.deleteProperty(commitMessages, normalizePath(repoPath));
	return saveDrafts(current, commitMessages);
}

/**
 * 读取完整状态快照供面板首屏一次取回。
 *
 * 含设置、布局、引用筛选与工作区；草稿按需经专用命令取回。
 *
 * @returns 快照。
 */
export function readSnapshot(): Omit<DocumentParts, 'drafts'> {
	const doc = load();
	return {
		settings: doc.settings,
		layout: doc.layout,
		refFilters: { ...doc.refFilters },
		workspaces: { ...doc.workspaces },
	};
}

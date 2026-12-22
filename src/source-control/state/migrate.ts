/**
 * 状态文档的版本迁移与分类：v1、v2、v3 与浏览器来源键共用的纯函数。
 */
import {
	DEFAULT_LAYOUT, coerceDrafts, coerceLayout, coerceRefFilters, coerceRepoLocations, coerceWorkspace,
	coerceWorkspaces, legacyRefFilterStored, normalizeExpanded, normalizePath,
} from './shapes.js';
import type { CachedRepoLocation, DocumentParts, PanelLayout, RefFilterMap, StateDocument, WorkspaceState } from './shapes.js';
import { resolveSessionCwd } from './session-cwd.js';
import type { SessionCwdResolver } from './session-cwd.js';

/**
 * 把 v3 迁移来源文件（`schemaVersion: 3`）的各分区收敛成文档内容。
 *
 * @param raw - v3 迁移来源文件的原始对象。
 * @returns 分区内容。
 */
export function coerceLegacyV3(raw: Record<string, unknown>): DocumentParts {
	return partsOf({ ...storedPartsOf(raw), workspaces: coerceWorkspaces(raw.workspaces) });
}

/** 收敛 settings / layout / refFilters / drafts 四个分区；workspaces 由各路径单独给出。 */
function storedPartsOf(raw: Record<string, unknown>): Omit<DocumentParts, 'workspaces'> {
	return { settings: settingsOf(raw), layout: coerceLayout(raw.layout), refFilters: coerceRefFilters(raw.refFilters), drafts: coerceDrafts(raw.drafts) };
}

/** 把 settings 字段收敛成对象或 null。 */
function settingsOf(raw: Record<string, unknown>): Record<string, unknown> | null {
	return raw.settings !== null && typeof raw.settings === 'object' ? raw.settings as Record<string, unknown> : null;
}

/** 各迁移路径共用的分区组装：规整为标准字段顺序。 */
function partsOf(parts: DocumentParts): DocumentParts {
	const { settings, layout, refFilters, workspaces, drafts } = parts;
	return { settings, layout, refFilters, workspaces, drafts };
}

/** 一个工作区或会话的树状态；迁移与合并的中间形态，不含仓库位置。 */
export interface WorkspaceTree {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly updatedAt: number;
}

/**
 * 把按会话分区的选中/展开折合进按工作区键的树状态表。
 *
 * 一个会话只能还原出一个工作区；多个会话落到同一工作区时按 updatedAt 取最新一条——选中与展开
 * 是「上次离开这个地方时的样子」，取最近一次才符合预期，求并集会把用户从未在此展开过的节点带进来。
 *
 * @param trees - 就地合并的树状态表。
 * @param sessions - 按 sessionId 的选中与展开。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 无。
 */
export function foldSessionsIntoWorkspaces(
	trees: Map<string, WorkspaceTree>,
	sessions: Record<string, WorkspaceTree>,
	resolveCwd: SessionCwdResolver,
): void {
	for (const [sessionId, state] of Object.entries(sessions)) {
		if (state.selectedRepo === null && state.expandedRepos.length === 0) continue;
		const cwd = resolveCwd(sessionId);
		if (cwd === null) continue;
		const key = normalizePath(cwd);
		if (key === '') continue;
		const prev = trees.get(key);
		if (prev !== undefined && prev.updatedAt > state.updatedAt) continue;
		trees.set(key, { selectedRepo: state.selectedRepo, expandedRepos: state.expandedRepos, updatedAt: state.updatedAt });
	}
}

/**
 * 把树状态与仓库位置合成为工作区表。
 *
 * 两者是不同字段、不同来源，合并时不互相覆盖也不互相阻碍：仓库位置只有一个来源，树状态在会话之间
 * 按 updatedAt 竞争。updatedAt 取各来源的最大值；只有仓库位置、没有树状态的工作区用 stampedAt
 * （迁移时刻）作时间戳，否则该工作区会被立即判为过期。
 *
 * @param trees - 按工作区键的树状态。
 * @param reposByKey - 按工作区键的仓库位置。
 * @param existing - 现有工作区表；合并浏览器旧键时保留其中未被覆盖的字段与时间戳。
 * @param stampedAt - 仅仓库位置、无其它时间来源时的兜底时间戳。
 * @returns 工作区表。
 */
export function assembleWorkspaces(
	trees: ReadonlyMap<string, WorkspaceTree>,
	reposByKey: Readonly<Record<string, readonly CachedRepoLocation[]>>,
	existing: Readonly<Record<string, WorkspaceState>>,
	stampedAt: number,
): Record<string, WorkspaceState> {
	const keys = new Set<string>([...trees.keys(), ...Object.keys(reposByKey), ...Object.keys(existing)]);
	const out: Record<string, WorkspaceState> = {};
	for (const key of keys) {
		const tree = trees.get(key);
		const prev = Object.prototype.hasOwnProperty.call(existing, key) ? existing[key] : undefined;
		const incoming = Object.prototype.hasOwnProperty.call(reposByKey, key) ? reposByKey[key] : undefined;
		const repos = incoming ?? prev?.repos ?? [];
		if (tree === undefined && repos.length === 0 && prev === undefined) continue;
		out[key] = {
			selectedRepo: tree !== undefined ? tree.selectedRepo : prev?.selectedRepo ?? null,
			expandedRepos: tree !== undefined ? tree.expandedRepos : prev?.expandedRepos ?? [],
			repos: [...repos],
			updatedAt: Math.max(prev?.updatedAt ?? 0, tree?.updatedAt ?? 0) || stampedAt,
		};
	}
	return out;
}

/**
 * 把按会话的树状态与仓库位置折合成工作区表。
 *
 * @param sessions - 按 sessionId 的选中与展开。
 * @param reposByKey - 按工作区键的仓库位置。
 * @param existing - 现有工作区表。
 * @param stampedAt - 仅仓库位置、无其它时间来源时的兜底时间戳。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 工作区表。
 */
export function workspacesFromSessions(options: {
	readonly sessions: Record<string, WorkspaceTree>;
	readonly reposByKey: Readonly<Record<string, readonly CachedRepoLocation[]>>;
	readonly existing: Readonly<Record<string, WorkspaceState>>;
	readonly stampedAt: number;
	readonly resolveCwd: SessionCwdResolver;
}): Record<string, WorkspaceState> {
	const trees = new Map<string, WorkspaceTree>();
	foldSessionsIntoWorkspaces(trees, options.sessions, options.resolveCwd);
	return assembleWorkspaces(trees, options.reposByKey, options.existing, options.stampedAt);
}

/** 迁移来源 entries 里的键前缀。 */
const V1_SELECTION_PREFIX = 'dsh-source-control-selection:';
const V1_EXPANDED_PREFIX = 'dsh-source-control-expanded:';
const V1_REF_FILTER_KEY = 'dsh-source-control-ref-filter';
const V1_REF_FILTER_PREFIX = 'dsh-source-control-ref-filter:';
const V1_SETTINGS_KEY = 'dsh-source-control-settings';
const V1_REPO_OPEN_KEY = 'dsh-source-control-repo-open';
const V1_GRAPH_OPEN_KEY = 'dsh-source-control-graph-open';
const V1_GRAPH_HEIGHT_KEY = 'dsh-source-control-graph-height';
const V1_REPO_HEIGHT_KEY = 'dsh-source-control-repo-height';
const V1_DRAFT_PREFIX = 'ggg-commit-msg:';

/** 基线与迁移共用的分类结果。 */
/** 基线与迁移共用的分类结果：文档的四个分区加按会话分组的树状态。 */
interface ClassifiedEntries extends Omit<DocumentParts, 'workspaces'> {
	readonly sessions: Record<string, WorkspaceTree>;
}

/**
 * 把平铺 entries 按类型分类。
 *
 * 纯函数，供文档迁移与浏览器来源键合并共用。expanded 统一成 string[]（数组直接用、字符串
 * JSON.parse 失败给空）；ref-filter 全局表与旧按仓库键合并（全局表优先）；路径键过 normalizePath；
 * 草稿只留非空。layout 在 entries 无任何布局键时为 null。
 *
 * @param entries - 平铺 entries。
 * @param fallbackUpdatedAt - 会话 updatedAt 缺省时刻。
 * @returns 分类结果。
 */
export function classifyEntries(entries: Record<string, unknown>, fallbackUpdatedAt: number): ClassifiedEntries {
	const settings = entries[V1_SETTINGS_KEY];
	const hasLayoutKey = V1_REPO_OPEN_KEY in entries || V1_GRAPH_OPEN_KEY in entries || V1_GRAPH_HEIGHT_KEY in entries || V1_REPO_HEIGHT_KEY in entries;
	const layout: PanelLayout | null = hasLayoutKey ? {
		repoOpen: typeof entries[V1_REPO_OPEN_KEY] === 'boolean' ? entries[V1_REPO_OPEN_KEY] : DEFAULT_LAYOUT.repoOpen,
		graphOpen: typeof entries[V1_GRAPH_OPEN_KEY] === 'boolean' ? entries[V1_GRAPH_OPEN_KEY] : DEFAULT_LAYOUT.graphOpen,
		graphHeight: typeof entries[V1_GRAPH_HEIGHT_KEY] === 'number' ? entries[V1_GRAPH_HEIGHT_KEY] : DEFAULT_LAYOUT.graphHeight,
		repoHeight: typeof entries[V1_REPO_HEIGHT_KEY] === 'number' ? entries[V1_REPO_HEIGHT_KEY] : DEFAULT_LAYOUT.repoHeight,
	} : null;

	// 一次遍历收齐四类来源键：ref-filter 按仓库键折合取值（全局表随后叠加，以全局表优先）；
	// selection 与 expanded 按 sessionId 配对；草稿只留非空 ggg-commit-msg: 键。
	const refFilters: RefFilterMap = {};
	const selections = new Map<string, string>();
	const expandeds = new Map<string, string[]>();
	const commitMessages: Record<string, string> = {};
	for (const [key, value] of Object.entries(entries)) {
		if (key.startsWith(V1_REF_FILTER_PREFIX)) {
			const stored = legacyRefFilterStored(value);
			if (stored !== null) refFilters[normalizePath(key.slice(V1_REF_FILTER_PREFIX.length))] = stored;
		} else if (key.startsWith(V1_SELECTION_PREFIX)) {
			if (typeof value === 'string') selections.set(key.slice(V1_SELECTION_PREFIX.length), value);
		} else if (key.startsWith(V1_EXPANDED_PREFIX)) {
			expandeds.set(key.slice(V1_EXPANDED_PREFIX.length), normalizeExpanded(value));
		} else if (key.startsWith(V1_DRAFT_PREFIX)) {
			if (typeof value === 'string' && value !== '') commitMessages[normalizePath(key.slice(V1_DRAFT_PREFIX.length))] = value;
		}
	}
	const globalMap = entries[V1_REF_FILTER_KEY];
	if (globalMap !== null && typeof globalMap === 'object') {
		for (const [key, value] of Object.entries(globalMap as Record<string, unknown>)) {
			if (value === 'all') refFilters[normalizePath(key)] = 'all';
			else if (Array.isArray(value) && value.every((id) => typeof id === 'string')) refFilters[normalizePath(key)] = value;
		}
	}

	const sessions: Record<string, WorkspaceTree> = {};
	const sessionIds = new Set<string>([...selections.keys(), ...expandeds.keys()]);
	for (const id of sessionIds) {
		const selected = selections.get(id) ?? null;
		const expanded = expandeds.get(id) ?? [];
		if (selected === null && expanded.length === 0) continue;
		sessions[id] = {
			selectedRepo: selected === null ? null : normalizePath(selected),
			expandedRepos: expanded.map(normalizePath),
			updatedAt: fallbackUpdatedAt,
		};
	}

	const drafts = Object.keys(commitMessages).length > 0 ? { commitMessages } : null;

	return {
		settings: settings !== null && typeof settings === 'object' ? settings as Record<string, unknown> : null,
		layout,
		refFilters,
		sessions,
		drafts,
	};
}

/**
 * 把顶层 repos 表折成按工作区键的仓库位置。
 *
 * @param repos - 顶层 repos 原始对象。
 * @returns 工作区键到仓库位置。
 */
function classifyRepos(repos: Record<string, unknown>): Record<string, CachedRepoLocation[]> {
	const out: Record<string, CachedRepoLocation[]> = {};
	for (const [key, value] of Object.entries(repos)) {
		const list = coerceRepoLocations(value);
		if (list.length > 0) out[normalizePath(key)] = list;
	}
	return out;
}

/**
 * 按当前结构组装文档。
 *
 * 写入时刻单点给出，各迁移与合并路径只提供分区内容。
 *
 * @param parts - 各分区内容。
 * @returns 文档。
 */
export function makeDocument(parts: DocumentParts): StateDocument {
	return { writtenAt: Date.now(), ...parts };
}

/**
 * 把 v1 文档（平铺 entries + 顶层 repos）迁移到当前结构。
 *
 * 纯函数，单独可测。entries 分类复用 {@link classifyEntries}；仓库位置按工作区键归一；会话的
 * 选中与展开经 resolveCwd 折进工作区。同一工作区的多条会话按 updatedAt 取最新一条。
 *
 * @param raw - v1 原始对象。
 * @param fallbackUpdatedAt - 会话 updatedAt 缺省时刻（磁盘 mtime）。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 各分区内容。
 */
export function migrateV1ToV3(raw: Record<string, unknown>, fallbackUpdatedAt: number, resolveCwd: SessionCwdResolver): DocumentParts {
	const entries = (raw.entries !== null && typeof raw.entries === 'object' ? raw.entries : {}) as Record<string, unknown>;
	const repos = (raw.repos !== null && typeof raw.repos === 'object' ? raw.repos : {}) as Record<string, unknown>;
	const classified = classifyEntries(entries, fallbackUpdatedAt);
	const workspaces = workspacesFromSessions({ sessions: classified.sessions, reposByKey: classifyRepos(repos), existing: {}, stampedAt: fallbackUpdatedAt, resolveCwd });
	return partsOf({ settings: classified.settings, layout: classified.layout, refFilters: classified.refFilters, workspaces, drafts: classified.drafts });
}

/**
 * 把 v2 文档（按会话分区的 sessions + 独立的 repoLocations）迁移到当前结构。
 *
 * 纯函数，单独可测。会话的选中与展开经 resolveCwd 折进工作区；同一工作区的多条会话按
 * updatedAt 取最新一条。仓库位置按工作区键并入同一表。
 *
 * @param raw - v2 原始对象。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 各分区内容。
 */
export function migrateV2ToV3(raw: Record<string, unknown>, resolveCwd: SessionCwdResolver = resolveSessionCwd): DocumentParts {
	const locations = raw.repoLocations !== null && typeof raw.repoLocations === 'object' ? raw.repoLocations as Record<string, unknown> : {};
	const reposByKey: Record<string, CachedRepoLocation[]> = {};
	for (const [key, value] of Object.entries(locations)) {
		const list = coerceRepoLocations(value);
		if (list.length > 0) reposByKey[normalizePath(key)] = list;
	}

	const sessionsRaw = raw.sessions !== null && typeof raw.sessions === 'object' ? raw.sessions as Record<string, unknown> : {};
	const sessions: Record<string, WorkspaceTree> = {};
	for (const [id, value] of Object.entries(sessionsRaw)) {
		const ws = coerceWorkspace(value);
		if (ws === null) continue;
		sessions[id] = { selectedRepo: ws.selectedRepo, expandedRepos: ws.expandedRepos, updatedAt: ws.updatedAt };
	}
	const workspaces = workspacesFromSessions({ sessions, reposByKey, existing: {}, stampedAt: Date.now(), resolveCwd });
	return partsOf({ ...storedPartsOf(raw), workspaces });
}

/**
 * 合并两份草稿，后者覆盖前者。
 *
 * @param base - 基线草稿。
 * @param patch - 待合并草稿。
 * @returns 合并结果；都为 null 时为 null。
 */
export function mergeDrafts(base: { readonly commitMessages: Record<string, string> } | null, patch: { readonly commitMessages: Record<string, string> } | null): { readonly commitMessages: Record<string, string> } | null {
	if (patch === null) return base;
	if (base === null) return patch;
	return { commitMessages: { ...base.commitMessages, ...patch.commitMessages } };
}

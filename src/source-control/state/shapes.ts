/**
 * 状态文档的形状、默认值与收敛函数。
 */
import { normalizePath } from '../../shared/path-key.js';
import type { PanelLayout } from '../../shared/panel-layout.js';
import { idsOf, refIdOf } from '../../shared/ref-id.js';
export { idsOf };
export { normalizePath };
export type { PanelLayout } from '../../shared/panel-layout.js';

/** 一个工作区的仓库位置缓存条目。 */
export interface CachedRepoLocation {
	readonly path: string;
	readonly name: string;
}

/** 一个工作区根的聚合状态：选中仓库、展开集合、已知仓库位置与更新时刻。 */
export interface WorkspaceState {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly repos: readonly CachedRepoLocation[];
	readonly updatedAt: number;
}

/** 引用筛选持久化表：仓库键到「全部」或手选 id 列表；自动模式不落盘。 */
export type RefFilterMap = Record<string, 'all' | string[]>;

/** 文档的各分区内容。 */
export interface DocumentParts {
	readonly settings: Record<string, unknown> | null;
	readonly layout: PanelLayout | null;
	readonly refFilters: RefFilterMap;
	readonly workspaces: Record<string, WorkspaceState>;
	readonly drafts: { readonly commitMessages: Record<string, string> } | null;
}

/** 落进 storage domain 的文档：分区内容加一个写入时刻。 */
export interface StateDocument extends DocumentParts {
	/** 最后一次写入的时刻（毫秒）；导入时据此判断新旧。 */
	readonly writtenAt: number;
}

const asRecord = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' ? value as Record<string, unknown> : null);

const recordEntries = (value: unknown): Array<[string, unknown]> => Object.entries(asRecord(value) ?? {});

const stringArrayOf = (value: unknown): string[] | null => (Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null);

/** 布局缺省值，与客户端 use-panel-layout.ts 对齐。 */
export const DEFAULT_LAYOUT: PanelLayout = { repoOpen: true, graphOpen: true, graphHeight: 320, repoHeight: 200 };

export function coerceLayout(value: unknown, defaults: PanelLayout = DEFAULT_LAYOUT): PanelLayout | null {
	const v = asRecord(value);
	if (v === null) return null;
	return {
		repoOpen: typeof v.repoOpen === 'boolean' ? v.repoOpen : defaults.repoOpen,
		graphOpen: typeof v.graphOpen === 'boolean' ? v.graphOpen : defaults.graphOpen,
		graphHeight: typeof v.graphHeight === 'number' ? v.graphHeight : defaults.graphHeight,
		repoHeight: typeof v.repoHeight === 'number' ? v.repoHeight : defaults.repoHeight,
	};
}

export function coerceRefFilters(value: unknown): RefFilterMap {
	const entries = recordEntries(value);
	return Object.fromEntries(entries.filter(([, entry]) => entry === 'all' || stringArrayOf(entry) !== null)
		.map(([key, entry]) => [key, entry === 'all' ? 'all' : entry as string[]]));
}

/**
 * 把一个工作区的原始对象收敛成 WorkspaceState。
 *
 * @param value - 工作区原始值。
 * @returns 工作区状态；形状不可用时为 null。
 */
export function coerceWorkspace(value: unknown): WorkspaceState | null {
	const w = asRecord(value);
	if (w === null) return null;
	return {
		selectedRepo: typeof w.selectedRepo === 'string' ? w.selectedRepo : null,
		expandedRepos: Array.isArray(w.expandedRepos) ? w.expandedRepos.filter((x): x is string => typeof x === 'string') : [],
		repos: coerceRepoLocations(w.repos),
		updatedAt: typeof w.updatedAt === 'number' ? w.updatedAt : Date.now(),
	};
}

export function coerceWorkspaces(value: unknown): Record<string, WorkspaceState> {
	const out: Record<string, WorkspaceState> = {};
	for (const [key, v] of recordEntries(value)) {
		const ws = coerceWorkspace(v);
		if (ws !== null) out[key] = ws;
	}
	return out;
}

/**
 * 把一组仓库位置收敛成条目列表。
 *
 * @param value - 原始数组。
 * @returns 条目列表；非法项丢弃。
 */
export function coerceRepoLocations(value: unknown): CachedRepoLocation[] {
	if (!Array.isArray(value)) return [];
	const out: CachedRepoLocation[] = [];
	for (const item of value) {
		if (item === null || typeof item !== 'object') continue;
		const { path, name } = item as Record<string, unknown>;
		if (typeof path === 'string' && typeof name === 'string') out.push({ path, name });
	}
	return out;
}

export function coerceDrafts(value: unknown): { readonly commitMessages: Record<string, string> } | null {
	const cm = asRecord(asRecord(value)?.commitMessages);
	if (cm === null) return null;
	const out: Record<string, string> = {};
	for (const [key, v] of Object.entries(cm)) {
		if (typeof v === 'string' && v !== '') out[key] = v;
	}
	return Object.keys(out).length > 0 ? { commitMessages: out } : null;
}


/**
 * 把迁移来源按仓库键的 \`{ mode, selected }\` 折合成持久化形态。
 *
 * @param value - 迁移来源里的持久化值。
 * @returns \`'all'\` 或手选 id 列表；自动模式或不可识别时为 null（不落盘）。
 */
export function legacyRefFilterStored(value: unknown): 'all' | string[] | null {
	const v = asRecord(value);
	if (v === null || v.mode === 'auto') return null;
	if (v.mode === 'all') return 'all';
	if (v.mode !== 'manual') return null;
	const names = idsOf(v.selected);
	return names.length === 0 ? null : names.map((name) => refIdOf(name, name.includes('/') ? 'remote' : 'branch'));
}

/**
 * 把 expanded 的两种历史形态统一成 string[]。
 *
 * @param value - 数组或字符串化的 JSON 数组。
 * @returns 节点 id 列表。
 */
export function normalizeExpanded(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
	if (typeof value === 'string') {
		try {
			const parsed: unknown = JSON.parse(value);
			return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
		} catch {
			return [];
		}
	}
	return [];
}

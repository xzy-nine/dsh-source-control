/**
 * 调试信息：取宿主运行态，并把未类型化载荷收窄成{@link DebugInfo}。
 *
 * 运行态与所选仓库无关，因此工作区未知时也照常读取。
 */
import { numberOf, recordListOf, stringListOf, stringOf } from '../../shared/record-list.ts';
import { requireApi } from './http.ts';
import type {
	DebugCache, DebugCacheStore, DebugChildren, DebugGate, DebugInfo, DebugOperation, DebugUnsafeRepo, DebugWorkspace,
} from '../../shared/debug-info.ts';


/**
 * 读子进程分组。
 *
 * @param value - 载荷字段。
 * @returns 分组数组。
 */
function childrenOf(value: unknown): DebugChildren {
	const record = value as Record<string, unknown> | undefined;
	const longestMs = record === undefined ? undefined : record.longestMs;
	return {
		total: numberOf(record?.total),
		groups: recordListOf(record?.groups).map((group) => ({ command: stringOf(group.command), count: numberOf(group.count) })),
		longestMs: typeof longestMs === 'number' && Number.isFinite(longestMs) ? longestMs : null,
	};
}

/**
 * 读闸门占用。
 *
 * @param value - 载荷字段。
 * @returns 上限、已占额度与排队数。
 */
function gateOf(value: unknown): DebugGate {
	const record = value as Record<string, unknown> | undefined;
	return { limit: numberOf(record?.limit), running: numberOf(record?.running), waiting: numberOf(record?.waiting) };
}

/**
 * 读缓存占用。
 *
 * @param value - 载荷字段。
 * @returns 各存储占用与超大仓库数。
 */
function cacheOf(value: unknown): DebugCache {
	const record = value as Record<string, unknown> | undefined;
	return {
		stores: recordListOf(record?.stores).map((store): DebugCacheStore => ({
			name: stringOf(store.name), size: numberOf(store.size), limit: numberOf(store.limit),
		})),
		oversized: numberOf(record?.oversized),
	};
}

/**
 * 读取宿主运行态。
 *
 * @param cwd - 会话工作区路径；未知时传 null。
 * @returns 运行态快照。
 */
export async function loadDebugInfo(cwd: string | null): Promise<DebugInfo> {
	const payload = await requireApi(cwd ?? '', { command: 'debugInfo' });
	return {
		children: childrenOf(payload.children),
		gate: gateOf(payload.gate),
		operations: recordListOf(payload.operations).map((item): DebugOperation => ({
			kind: stringOf(item.kind), readOnly: item.readOnly === true, repo: stringOf(item.repo),
		})),
		idle: payload.idle === true,
		workspaces: recordListOf(payload.workspaces).map((item): DebugWorkspace => ({
			root: stringOf(item.root), active: item.active === true, repos: stringListOf(item.repos),
		})),
		repositories: numberOf(payload.repositories),
		watchedWorkspaces: numberOf(payload.watchedWorkspaces),
		unsafe: recordListOf(payload.unsafe).map((item): DebugUnsafeRepo => ({
			repo: stringOf(item.repo), directory: stringOf(item.directory),
		})),
		cache: cacheOf(payload.cache),
		logDir: stringOf(payload.logDir),
		currentLogFile: typeof payload.currentLogFile === 'string' && payload.currentLogFile !== '' ? payload.currentLogFile : null,
	};
}
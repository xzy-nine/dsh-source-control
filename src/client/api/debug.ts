/**
 * 调试信息：取宿主运行态，并把未类型化载荷收窄成{@link DebugInfo}。
 *
 * 运行态与所选仓库无关，因此工作区未知时也照常读取。
 */
import { numberOf, recordListOf, stringListOf, stringOf } from '../../shared/record-list.ts';
import { callApi } from './http.ts';
import { sourceControlRemote } from './remote.ts';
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
	const longestSince = record === undefined ? undefined : record.longestSince;
	return {
		total: numberOf(record?.total),
		groups: recordListOf(record?.groups).map((group) => ({ command: stringOf(group.command), count: numberOf(group.count) })),
		longestMs: typeof longestMs === 'number' && Number.isFinite(longestMs) ? longestMs : null,
		longestSince: typeof longestSince === 'number' && Number.isFinite(longestSince) ? longestSince : null,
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
	const payload = await callApi(cwd ?? '', { command: 'debugInfo' });
	return debugInfoOf(payload);
}

/** 调试信息实时流回调。 */
export interface DebugInfoHandlers {
	/** 收到一帧快照。 */
	readonly onInfo: (info: DebugInfo) => void;
	/** 流结束且未取消时的失败原因。 */
	readonly onError?: (message: string) => void;
	/** 取消信号。 */
	readonly signal?: AbortSignal;
}

/**
 * 把线上帧的 info 载荷收窄成 {@link DebugInfo}。
 *
 * @param payload - 帧里的 info 字段。
 * @returns 运行态快照。
 */
export function debugInfoOf(payload: Record<string, unknown>): DebugInfo {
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

/**
 * 订阅宿主实时推送的调试信息；取消或流结束时释放。
 *
 * @param handlers - 快照、失败回调与取消信号。
 * @returns 无；流在某次失败时调用 onError 后结束。
 */
export async function subscribeDebugInfo(handlers: DebugInfoHandlers): Promise<void> {
	const remoteNamespace = await sourceControlRemote();
	const handle = remoteNamespace.watchDebug({ repo: '' }, handlers.signal);
	try {
		for await (const frame of handle) {
			handlers.onInfo(debugInfoOf(frame.info as unknown as Record<string, unknown>));
		}
	} catch (error) {
		if (handlers.signal?.aborted !== true) handlers.onError?.(error instanceof Error ? error.message : String(error));
	} finally {
		handle.dispose?.();
	}
}

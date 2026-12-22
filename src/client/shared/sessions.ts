/**
 * 会话列表服务的最小面与就绪判定。
 */

/** 会话列表服务的最小面。 */
export interface SessionsListLike {
	readonly list?: {
		getSnapshot(): unknown;
		subscribe(listener: () => void): () => void;
	};
	getSnapshot?: () => unknown;
	subscribe?: (listener: () => void) => () => void;
}

/**
 * 取可用会话列表；服务缺失或列表不提供快照与订阅时为 undefined。
 *
 * @param sessions - sessions 服务（任意来源）。
 * @returns 可用的列表，或 undefined。
 */
export function sessionsListOf(sessions: unknown): { getSnapshot(): unknown; subscribe(listener: () => void): () => void } | undefined {
	const list = (sessions as SessionsListLike | undefined)?.list;
	if (list === undefined || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') return undefined;
	return list;
}

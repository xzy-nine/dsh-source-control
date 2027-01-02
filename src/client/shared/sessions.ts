/**
 * 会话列表服务的最小面与就绪判定。
 */

/** 可观察快照源的最小面。 */
export interface SnapshotSourceLike {
	getSnapshot(): unknown;
	subscribe(listener: () => void): () => void;
}

/** 会话列表服务的最小面。 */
export interface SessionsListLike {
	readonly list?: SnapshotSourceLike;
	getSnapshot?: () => unknown;
	subscribe?: (listener: () => void) => () => void;
}

/**
 * 取可用会话列表；服务缺失或列表不提供快照与订阅时为 undefined。
 *
 * @param sessions - sessions 服务（任意来源）。
 * @returns 可用的列表，或 undefined。
 */
export function sessionsListOf(sessions: unknown): SnapshotSourceLike | undefined {
	const list = (sessions as SessionsListLike | undefined)?.list;
	if (list === undefined || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') return undefined;
	return list;
}

/**
 * 订阅一组快照源；无效或订阅抛错的来源跳过。
 *
 * @param sources - 待订阅的快照源。
 * @param listener - 任一来源变化时的回调。
 * @returns 取消全部订阅的函数。
 */
export function subscribeAll(sources: ReadonlyArray<SnapshotSourceLike | undefined>, listener: () => void): () => void {
	const unsubscribes: Array<() => void> = [];
	for (const source of sources) {
		if (source === undefined) continue;
		try {
			const unsubscribe = source.subscribe(listener);
			if (typeof unsubscribe === 'function') unsubscribes.push(unsubscribe);
		} catch {
			/* 单个来源订阅失败不影响其它来源 */
		}
	}
	return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
}

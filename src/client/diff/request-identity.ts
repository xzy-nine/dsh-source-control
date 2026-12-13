/**
 * 差异页取数的身份校验。
 *
 * 同一页切换文件、切换作用域或动作后重取都会各发一条请求，且都不取消：请求回来时页面可能已经
 * 换成别的内容。一条结果只在自己仍是最后发出、且页面内容仍是发起时那一份时才可以写进页面状态。
 *
 * 序号单独不足以判定：动作收尾（`runResolve`）发起重取时序号是新的，文件却可能已经换过，那一份
 * `hunkList` 属于旧文件。因此身份带上发起时的文件与作用域。
 */

/** 页面当前的内容坐标：同一坐标下取回的结果才能装进页面。 */
export interface DiffPageKey {
	/** 当前文件路径。 */
	readonly path: string;
	/** 当前作用域身份。 */
	readonly scope: string;
}

/** 一次取数的身份。 */
export interface DiffRequest extends DiffPageKey {
	/** 该实例内的递增序号。 */
	readonly seq: number;
	/** 发起时读的是否暂存区。 */
	readonly staged: boolean;
}

/**
 * 取一条新身份。
 *
 * @param previous - 上一条身份；尚无取数时为 null。
 * @param page - 发起时的页面坐标。
 * @param staged - 发起时读的是否暂存区。
 * @returns 本次取数的身份。
 */
export function nextDiffRequest(previous: DiffRequest | null, page: DiffPageKey, staged: boolean): DiffRequest {
	return { seq: (previous?.seq ?? 0) + 1, path: page.path, scope: page.scope, staged };
}

/**
 * 该身份是否仍对得上页面。
 *
 * @param latest - 最后发出的身份。
 * @param request - 待判定的身份。
 * @param page - 当前页面坐标。
 * @returns 序号、文件与作用域都对得上时为 true。
 */
export function isCurrentDiffRequest(latest: DiffRequest, request: DiffRequest, page: DiffPageKey): boolean {
	return latest.seq === request.seq && latest.path === page.path && latest.scope === page.scope;
}
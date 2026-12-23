/**
 * 路由层的运行期状态归属。
 */

/**
 * 路由层的运行期状态：每个路由实例一份。
 *
 * 并发合并的在飞表、仓库判定缓存的 TTL 与判定表都挂在实例上；
 * {@link registerGgRoutes} 为每次注册造一份新状态并设为当前实例。
 */
export interface RoutesState {
	readonly inFlightPayloads: Map<string, Promise<Record<string, unknown>>>;
	repoPathTtlMs: number;
	readonly repoPathChecks: Map<string, { value: boolean; expiresAt: number }>;
	discoverMaxDepth: number;
}

/** 造一份路由运行期状态。 */
export function createRoutesState(): RoutesState {
	return { inFlightPayloads: new Map(), repoPathTtlMs: 5000, repoPathChecks: new Map(), discoverMaxDepth: 3 };
}

/** 当前路由运行期状态；未注册时为 undefined，由 {@link currentRoutesState} 懒建一份。 */
let activeRoutesState: RoutesState | undefined;

/**
 * 安装一份新的路由运行期状态。
 *
 * @param state - 新的运行期状态。
 * @returns 无。
 */
export function installRoutesState(state: RoutesState): void {
	activeRoutesState = state;
}

/** 当前路由运行期状态；未注册时懒建一份。 */
export function currentRoutesState(): RoutesState {
	if (activeRoutesState === undefined) activeRoutesState = createRoutesState();
	return activeRoutesState;
}

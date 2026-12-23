/**
 * 仓库变化通知的分发与写入标记的判定。
 */
import type { WatcherState } from './state.js';
import { rearm } from './timing.js';
import { repositoryOwningPath } from '../repo/repo-watch-registry.js';

/**
 * 向一组订阅者分发一次通知。
 *
 * 单个订阅者抛错不影响其它订阅者：一处面板渲染失败不该让另一处也收不到。
 *
 * @param listeners - 订阅者集合。
 * @param repo - 仓库或工作区路径。
 * @returns 无。
 */
export function dispatch(listeners: { snapshot(): Array<(repo: string) => void> }, repo: string): void {
	for (const listener of listeners.snapshot()) {
		try {
			listener(repo);
		} catch {
			/* 单个订阅者异常不影响其它订阅者 */
		}
	}
}

/**
 * 撤掉一个仓库合并中的内容变化通知。
 *
 * @param state - 监视状态。
 * @param key - 仓库标识。
 * @returns 无。
 */
export function clearRepoPending(state: WatcherState, key: string): void {
	const timer = state.repoPending.get(key);
	if (timer === undefined) return;
	clearTimeout(timer);
	state.repoPending.delete(key);
}

/**
 * 按已解析的路径找出所属仓库，找到时交给回调。
 *
 * @param path - 任意路径。
 * @param use - 找到时调用，参数为仓库路径。
 * @returns 无。
 */
export function repoOwningOrNull(path: string, use: (repo: string) => void): void {
	const repo = repositoryOwningPath(path);
	if (repo !== null) use(repo);
}

/**
 * 排一次仓库内容变化通知。
 *
 * @param state - 监视状态。
 * @param key - 仓库标识。
 * @param repo - 仓库路径。
 * @returns 无。
 */
export function scheduleRepo(state: WatcherState, key: string, repo: string): void {
	state.repoPending.set(key, rearm(state, state.repoPending.get(key) ?? null, state.repoCoalesceMs, () => {
		state.repoPending.delete(key);
		dispatch(state.worktreeListeners, repo);
	}));
}

/**
 * 按未结算的写入标记发一次内容变化通知，并把它记为已结算。
 *
 * @param state - 监视状态。
 * @param id - 仓库标识。
 * @param repo - 仓库路径。
 * @param startEpoch - 扫描开始时的批次。
 * @returns 发过通知时为 true。
 */
export function notifyIfMarked(state: WatcherState, id: string, repo: string, startEpoch: number): boolean {
	if (!markedSince(state, id, startEpoch)) return false;
	dispatch(state.worktreeListeners, repo);
	settleMark(state, id, startEpoch);
	return true;
}

/**
 * 判定一个仓库在扫描开始时是否已有未结算的写入标记。
 *
 * @param state - 监视状态。
 * @param id - 仓库标识。
 * @param startEpoch - 扫描开始时的批次。
 * @returns 有标记时为 true。
 */
export function markedSince(state: WatcherState, id: string, startEpoch: number): boolean {
	const mark = state.touchedRepos.get(id);
	return mark !== undefined && mark.epoch <= startEpoch && !mark.settled;
}

/**
 * 记下一条标记已发过通知，等结算扫描清掉它。
 *
 * @param state - 监视状态。
 * @param id - 仓库标识。
 * @param startEpoch - 扫描开始时的批次。
 * @returns 无。
 */
export function settleMark(state: WatcherState, id: string, startEpoch: number): void {
	const mark = state.touchedRepos.get(id);
	if (mark === undefined || mark.epoch > startEpoch) return;
	mark.settled = true;
}

/**
 * 在立即扫描之后清掉已结算的标记。
 *
 * 结算扫描完成后标记才失效：它保证了「落盘后至少再通知一次」，而清早了会让那次通知落空。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
export function scheduleSettleMarks(state: WatcherState): void {
	rearm(state, null, state.repoCoalesceMs * 2, () => {
		for (const [id, mark] of state.touchedRepos) {
			if (mark.settled && mark.epoch < state.touchEpoch) state.touchedRepos.delete(id);
		}
	});
}

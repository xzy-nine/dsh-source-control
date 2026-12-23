/**
 * 工具调用、文件写入与会话空闲三个触发源的排程。
 */
import { logInfo } from '../log/logger.js';
import { nodeId } from '../repo/repo-node.js';
import {
	clearRegistry, isWorkspaceActive, registeredRepositories, registeredWorkspaces,
	repositoryCount, workspaceCount,
} from '../repo/repo-watch-registry.js';
import type { DebugWorkspace } from '../../shared/debug-info.js';
import { nextToolScanDelay } from './backoff.js';
import type { WatcherState, WorkspaceScanner } from './state.js';
import { cancel, earliest, rearm } from './timing.js';
import { clearRepoPending, dispatch, repoOwningOrNull, scheduleRepo, scheduleSettleMarks } from './notify.js';
import { scanRepositoriesNowIn } from './scanning.js';

/**
 * 让唯一的空闲定时器指向两个截止时刻里较早的那一个。
 *
 * 只在生效截止时刻变化时重排：两个候选都没变时保留原定时器，避免一次工具调用重复清建句柄。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
function syncIdleTimer(state: WatcherState): void {
	const next = earliest(state.turnIdleDeadline, state.workIdleDeadline);
	if (next === state.idleDeadline) return;
	state.idleDeadline = next;
	state.idleTimer = cancel(state.idleTimer);
	if (next === null) return;
	state.idleTimer = rearm(state, null, Math.max(0, next - Date.now()), () => { onIdleDue(state); });
}

/**
 * 记一次工具调用结算：当前间隔到期后触发一次扫描。
 *
 * 窗口内的重复调用只置「有待处理」标志，不排新的扫描。工具活动不推迟空闲判定，只设定一次
 * 持续工作的保底截止时刻，因此工作再密集也会到期刷新。
 *
 * 扫描没有造成任何通知时按倍率后延下一次间隔，直到 {@link TOOL_SCAN_BACKOFF_MAX_MS}；
 * 收到文件写入标记或用户手动刷新时复位。非编辑类工具大多不改仓库，固定 3 秒扫一次会让稳态
 * 付出可避免的成本。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
export function noteToolActivityIn(state: WatcherState): void {
	state.toolScanPending = true;
	if (state.workIdleDeadline === null) state.workIdleDeadline = Date.now() + state.sessionWorkIdleMs;
	syncIdleTimer(state);
	if (state.toolScanTimer !== null) return;
	scheduleToolScan(state);
}

/**
 * 按当前间隔排一次工具调用扫描。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
function scheduleToolScan(state: WatcherState): void {
	state.toolScanTimer = rearm(state, null, state.toolScanDelayMs, () => {
		state.toolScanTimer = null;
		if (!state.toolScanPending) return;
		state.toolScanPending = false;
		void scanRepositoriesNowIn(state).then((outcome) => {
			state.toolScanDelayMs = nextToolScanDelay(state.toolScanDelayMs, outcome.notified, state.toolScanThrottleMs);
		}, () => { /* 扫描失败按无更新处理，下一轮仍按当前间隔 */ });
	});
}

/**
 * 把工具调用扫描的间隔复位到初值。
 *
 * 用户手动刷新时调用：那一轮取数由面板直接发起，不经过本模块，退避状态只能由调用方复位。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
export function resetToolScanBackoffIn(state: WatcherState): void {
	state.toolScanDelayMs = state.toolScanThrottleMs;
	// 已排定的扫描按旧间隔在等：有待处理结算时按新间隔重排，没有时不新增扫描。
	if (state.toolScanTimer === null || !state.toolScanPending) return;
	state.toolScanTimer = cancel(state.toolScanTimer);
	scheduleToolScan(state);
}

/**
 * 排一轮立即扫描，并把它合并到当前节流窗口之外。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
function scheduleImmediateScan(state: WatcherState): void {
	if (state.immediateScanTimer !== null) return;
	state.immediateScanTimer = rearm(state, null, state.repoCoalesceMs, () => {
		state.immediateScanTimer = null;
		void scanRepositoriesNowIn(state);
	});
}

/**
 * 记一次文件写入：该仓库可能已变，立即扫描并复位退避。
 *
 * 写入事件本身就证明内容变了，因此不等节流窗口；{@link touchedRepos} 让扫描知道该通知哪个仓库。
 * 同一仓库的连续写入按 {@link repoCoalesceMs} 合并，避免一次多文件写入排出多轮扫描。
 *
 * @param state - 监视状态。
 * @param path - 被写入、编辑或删除的路径。
 * @returns 无。
 */
export function noteFileWriteIn(state: WatcherState, path: string): void {
	repoOwningOrNull(path, (repo) => {
		// 每次写入推进批次：扫描期间新到的标记因此晚于那一轮的起点，留给下一轮。
		state.touchEpoch += 1;
		state.touchedRepos.set(nodeId(repo), { epoch: state.touchEpoch, settled: false });
		state.toolScanDelayMs = state.toolScanThrottleMs;
		state.toolScanTimer = cancel(state.toolScanTimer);
		scheduleImmediateScan(state);
	});
}

/**
 * 工具结算后补一轮立即扫描。
 *
 * 写入意图发生在落盘之前，那次扫描可能读不到刚写的内容；结算时写已经落地，因此推进批次、
 * 让这一轮重新读到标记，并在它完成后清掉已结算的标记。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
export function noteToolSettledIn(state: WatcherState): void {
	state.touchEpoch += 1;
	if (state.touchedRepos.size === 0) return;
	scheduleImmediateScan(state);
	scheduleSettleMarks(state);
}

/**
 * 排一次会话空闲判定：静默 `sessionIdleDelayMs` 之后做全局刷新。
 *
 * 重复调用重置该截止时刻；工具活动不重置它。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
export function noteSessionIdleSoonIn(state: WatcherState): void {
	state.turnIdleDeadline = Date.now() + state.sessionIdleDelayMs;
	syncIdleTimer(state);
}

/**
 * 空闲判定的到期动作。
 *
 * 单个定时器到期即消费两个候选，因此不会连续刷新两次。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
function resetIdleDeadlines(state: WatcherState): void {
	state.idleTimer = null;
	state.idleDeadline = null;
	state.turnIdleDeadline = null;
	state.workIdleDeadline = null;
}

/**
 * 空闲定时器的到期动作：消费两个截止时刻后做一次全局刷新。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
function onIdleDue(state: WatcherState): void {
	resetIdleDeadlines(state);
	void noteSessionIdleIn(state);
}

/**
 * 执行一次全局刷新：扫描仓库树，并对每个已登记仓库发一次内容变化通知。
 *
 * 与工具调用扫描不同，这里不看写入标记：回合结束时只改引用的操作（`git tag`、`git branch -f`、
 * 手动 `git fetch`）没有写入事件，兜底轮询的两条判据（工作区签名与 HEAD）也命中不了，无条件
 * 通知是它们唯一的事件来源。代价是每个回合重取一次。
 *
 * @param state - 监视状态。
 * @returns 刷新完成后的 Promise。
 */
export async function noteSessionIdleIn(state: WatcherState): Promise<void> {
	await scanRepositoriesNowIn(state);
	for (const [, repo] of registeredRepositories()) dispatch(state.worktreeListeners, repo);
}

/**
 * 按已解析的目标路径标记一个仓库内容已变。
 *
 * 判定只做前缀比较，不读文件系统。
 *
 * @param state - 监视状态。
 * @param path - 被写入或删除的路径。
 * @returns 无。
 */
export function noteContextTouchIn(state: WatcherState, path: string): void {
	repoOwningOrNull(path, (repo) => { scheduleRepo(state, nodeId(repo), repo); });
}

/**
 * 读取当前被监视的工作区。
 *
 * @param state - 监视状态。
 * @returns 每个工作区根的活跃状态与上次扫描到的仓库。
 */
export function workspaceRuntimeInfoIn(state: WatcherState): DebugWorkspace[] {
	const out: DebugWorkspace[] = [];
	for (const [key, root] of registeredWorkspaces()) {
		out.push({ root, active: isWorkspaceActive(root), repos: state.workspaceSnapshots.get(key) ?? [] });
	}
	return out;
}

/**
 * 清空全部登记、快照与定时器，并注销订阅者。
 *
 * @param state - 监视状态。
 * @returns 无。
 */
export function closeRepositoryWatchersIn(state: WatcherState): void {
	logInfo('watcher', `关闭全部仓库监视登记：${String(repositoryCount())} 个仓库、${String(workspaceCount())} 个工作区`);
	clearRegistry();
	state.workspaceSnapshots.clear();
	state.repoStructures.clear();
	for (const key of [...state.repoPending.keys()]) clearRepoPending(state, key);
	state.toolScanTimer = cancel(state.toolScanTimer);
	state.idleTimer = cancel(state.idleTimer);
	state.immediateScanTimer = cancel(state.immediateScanTimer);
	state.touchedRepos.clear();
	state.toolScanDelayMs = state.toolScanThrottleMs;
	state.touchEpoch = 0;
	resetIdleDeadlines(state);
	state.toolScanPending = false;
	state.scanAgain = false;
	state.worktreeListeners.clear();
	state.treeListeners.clear();
}

/**
 * 注入工作区扫描的实现。
 *
 * 由宿主入口在装载时注入发现层的 `discoverWorkspace`：本模块不导入发现层，两边因此没有循环依赖。
 *
 * @param state - 监视状态。
 * @param scan - 扫描函数；传 null 关闭扫描。
 * @returns 无。
 */
export function setRepositoryScanIn(state: WatcherState, scan: WorkspaceScanner | null): void {
	state.scannerOverride = scan;
}

/**
 * 设置工具调用扫描的初时间隔。
 *
 * @param state - 监视状态。
 * @param ms - 初时间隔毫秒数。
 * @returns 无。
 */
export function setToolScanThrottleForTestIn(state: WatcherState, ms: number): void {
	state.toolScanThrottleMs = ms;
	state.toolScanDelayMs = ms;
}

/**
 * 设置仓库内容变化的合并窗口。
 *
 * @param state - 监视状态。
 * @param ms - 合并窗口毫秒数。
 * @returns 无。
 */
export function setRepoCoalesceForTestIn(state: WatcherState, ms: number): void {
	state.repoCoalesceMs = ms;
}

/**
 * 设置会话空闲判定的静默时长。
 *
 * @param state - 监视状态。
 * @param ms - 静默时长毫秒数。
 * @returns 无。
 */
export function setSessionIdleDelayForTestIn(state: WatcherState, ms: number): void {
	state.sessionIdleDelayMs = ms;
}

/**
 * 设置持续工作时的全局刷新保底间隔。
 *
 * @param state - 监视状态。
 * @param ms - 保底间隔毫秒数。
 * @returns 无。
 */
export function setSessionWorkIdleForTestIn(state: WatcherState, ms: number): void {
	state.sessionWorkIdleMs = ms;
}

/**
 * 当前工具调用扫描的间隔。
 *
 * @param state - 监视状态。
 * @returns 间隔毫秒数。
 */
export function toolScanDelayForTestIn(state: WatcherState): number {
	return state.toolScanDelayMs;
}

/**
 * 替换工作区扫描的实现。
 *
 * @param state - 监视状态。
 * @param scan - 扫描函数；传 null 关闭扫描。
 * @returns 无。
 */
export function setRepositoryScanForTestIn(state: WatcherState, scan: WorkspaceScanner | null): void {
	setRepositoryScanIn(state, scan);
}

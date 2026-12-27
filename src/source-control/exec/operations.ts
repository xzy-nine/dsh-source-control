/**
 * 在跑操作的登记、空闲判定与等待。
 */
import type { DebugOperation } from '../../shared/debug-info.js';
import { normalizeRepo } from './commands.js';
import { READ_ONLY_KINDS } from './state.js';
import type { GitOperation, GitOperationKind, GitRuntimeState } from './state.js';
import { notifyDebugChanged } from '../runtime/debug-events.js';

/**
 * 登记一条操作开始。
 *
 * @param state - 运行期状态。
 * @param repo - 规范化后的仓库路径。
 * @param kind - 操作类别。
 * @returns 该操作的句柄，用于结束登记。
 */
export function startOperation(state: GitRuntimeState, repo: string, kind: GitOperationKind): GitOperation {
	const operation: GitOperation = { kind, readOnly: READ_ONLY_KINDS.has(kind), repo };
	let set = state.runningOperations.get(repo);
	if (set === undefined) { set = new Set(); state.runningOperations.set(repo, set); }
	set.add(operation);
	notifyDebugChanged();
	return operation;
}

/**
 * 注销一条操作，并唤醒 idle 等待者。
 *
 * @param repo - 规范化后的仓库路径。
 * @param operation - 操作句柄。
 * @param state - 运行期状态。
 * @returns 无。
 */
export function endOperation(state: GitRuntimeState, repo: string, operation: GitOperation): void {
	const set = state.runningOperations.get(repo);
	if (set === undefined) return;
	set.delete(operation);
	if (set.size === 0) state.runningOperations.delete(repo);
	notifyDebugChanged();
	for (const notify of state.idleListeners) notify();
}

/**
 * 是否没有在跑的写操作满足给定判据。
 *
 * 只读操作从不计入：两个空闲判据的差别只在是否把联网命令算作「在跑」，遍历与仓库过滤
 * 因此共用这一处。
 *
 * @param repo - 限定仓库；省略时检查所有仓库。
 * @param matches - 该写操作是否算作阻塞。
 * @returns 没有匹配合适的写操作在跑时为 true。
 */
function noOperationMatches(state: GitRuntimeState, repo: string | undefined, matches: (operation: GitOperation) => boolean): boolean {
	for (const [key, set] of state.runningOperations) {
		if (repo !== undefined && key !== normalizeRepo(repo)) continue;
		for (const operation of set) {
			if (!operation.readOnly && matches(operation)) return false;
		}
	}
	return true;
}

/**
 * 读取在跑操作的快照。
 *
 * @param state - 运行期状态。
 * @returns 每条在跑操作的类别、只读标记与仓库。
 */
export function runningOperationInfosIn(state: GitRuntimeState): DebugOperation[] {
	const out: DebugOperation[] = [];
	for (const [repo, set] of state.runningOperations) {
		for (const operation of set) out.push({ kind: operation.kind, readOnly: operation.readOnly, repo });
	}
	return out;
}

/**
 * 是否没有写操作在跑（含联网命令）。
 *
 * 只读操作（status / log / diff / refs / config）不算忙：它们之间互不冲突，
 * 让它们参与判定会让刷新在只读查询期间一直等待。
 *
 * 读取视图不用它 —— 见 {@link isLocalSettledIn}：联网命令不改写本地状态，等它们会让两个分区
 * 在一次推送的整段时间里空白。
 *
 * @param repo - 限定仓库；省略时检查所有仓库。
 * @param state - 运行期状态。
 * @returns 没有写操作在跑时为 true。
 */
export function isGitIdleIn(state: GitRuntimeState, repo?: string): boolean {
	return noOperationMatches(state, repo, () => true);
}

/**
 * 是否没有会改写本地状态的操作在跑。
 *
 * 本地状态指工作区、索引与引用。与 {@link isGitIdleIn} 的区别是联网命令不算阻塞：推送与抓取期间
 * 本地对象库与工作区都不被改写，引用由 git 逐个原子更新（写中间文件后重命名），读到的要么是
 * 命令前、要么是命令后的一致状态。一次推送可能挂几十秒到几分钟，等它会让变更列表与提交图整段空白。
 *
 * 写操作（提交、合并、检出、重置等）仍要等：它们会连续改写多个引用与索引，中途读到的组合不一致。
 *
 * @param repo - 限定仓库；省略时检查所有仓库。
 * @param state - 运行期状态。
 * @returns 没有会改写本地状态的操作在跑时为 true。
 */
export function isLocalSettledIn(state: GitRuntimeState, repo?: string): boolean {
	return noOperationMatches(state, repo, (operation) => operation.kind !== 'network');
}

/**
 * 等到条件成立；每次有操作结束就重判一次。
 *
 * @param ready - 条件判据。
 * @param signal - 取消信号；已取消时立即返回。
 * @param state - 运行期状态。
 * @returns 无。
 */
async function waitUntil(state: GitRuntimeState, ready: () => boolean, signal?: AbortSignal): Promise<void> {
	while (!ready()) {
		if (signal?.aborted === true) return;
		await new Promise<void>((resolve) => {
			const notify = (): void => { state.idleListeners.delete(notify); resolve(); };
			state.idleListeners.add(notify);
		});
	}
}

/**
 * 等到没有写操作在跑（含联网命令）。
 *
 * 提交、合并这类会改写索引或工作区的操作，以及需要独占仓库的联网操作都用它。
 *
 * @param repo - 限定仓库；省略时等待所有仓库。
 * @param signal - 取消信号。
 * @param state - 运行期状态。
 * @returns 无。
 */
export async function whenGitIdleIn(state: GitRuntimeState, repo?: string, signal?: AbortSignal): Promise<void> {
	await waitUntil(state, () => isGitIdleIn(state, repo), signal);
}

/**
 * 等到没有会改写本地状态的操作在跑（联网命令不算）。
 *
 * 读工作区与读提交图都用它：推送与抓取期间本地状态不被改写，等它们会让两个分区在整段网络
 * 操作里空白。
 *
 * @param repo - 限定仓库；省略时等待所有仓库。
 * @param signal - 取消信号。
 * @param state - 运行期状态。
 * @returns 无。
 */
export async function whenLocalSettledIn(state: GitRuntimeState, repo?: string, signal?: AbortSignal): Promise<void> {
	await waitUntil(state, () => isLocalSettledIn(state, repo), signal);
}

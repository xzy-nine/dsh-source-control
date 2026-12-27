/**
 * 仓库与工作区的监视登记表。
 *
 * 只存「要监视哪些路径」，不持有扫描实现，因此不依赖任何发现逻辑。监视模块经它登记、发现模块
 * 经它登记扫描目标，两边都不必互相导入。
 *
 * 登记用于两件事：把已解析的路径折算成所属仓库，以及按工作区根发起扫描。
 */
import { nodeId } from './repo-node.js';
import { notifyDebugChanged } from '../runtime/debug-events.js';

/** 同时登记的仓库数上限；超出按登记顺序淘汰最早的。 */
const MAX_WATCHED_REPOS = 32;

/** 同时登记的工作区数上限；超出按登记顺序淘汰最早的。 */
const MAX_WATCHED_WORKSPACES = 8;

/** 仓库标识 -> 仓库路径；工作树与子模块同样登记。 */
const watchedRepos = new Map<string, string>();

/** 工作区标识 -> 工作区根路径。 */
const watchedWorkspaces = new Map<string, string>();

/**
 * 当前被会话显示的工作区根标识。
 *
 * `null` 表示客户端尚未声明，此时全部登记都按活跃处理（宿主单独运行时没有会话概念）。
 * 声明之后后台扫描只看这一集合；回到前台的工作区由客户端触发一次取数。
 */
let activeWorkspaces: Set<string> | null = null;

/**
 * 已应用的最后一版声明的来源实例与序号。
 *
 * 声明是各自独立的 HTTP 请求，早发的可能后到。客户端为每一版声明带实例标识与递增序号，
 * 宿主只在实例相同时比较序号：后到的旧声明因此不会把集合改回旧值。
 *
 * 实例标识不可省：浏览器重载后客户端的序号从 1 重新开始，只比序号会把新会话的正确声明当成
 * 旧声明丢掉，活动集合停在重载前的值，新会话的工作区从此不参与后台扫描。
 */
let appliedDeclaration = { owner: '', sequence: 0 };

/**
 * 按登记顺序淘汰超出上限的最早项。
 *
 * @param registry - 登记表。
 * @param limit - 条目上限。
 * @returns 被淘汰的标识。
 */
function trimRegistry(registry: Map<string, string>, limit: number): string[] {
	const removed: string[] = [];
	while (registry.size > limit) {
		const oldest = registry.keys().next();
		if (oldest.done === true) break;
		registry.delete(oldest.value);
		removed.push(oldest.value);
	}
	return removed;
}

/**
 * 登记一组仓库路径。
 *
 * @param repos - 仓库、工作树与子模块路径。
 * @returns 被淘汰的仓库标识。
 */
export function registerRepositories(repos: readonly string[]): string[] {
	let changed = false;
	for (const repo of repos) {
		if (repo === '') continue;
		const key = nodeId(repo);
		if (watchedRepos.has(key)) continue;
		watchedRepos.set(key, repo);
		changed = true;
	}
	const removed = trimRegistry(watchedRepos, MAX_WATCHED_REPOS);
	if (changed || removed.length > 0) notifyDebugChanged();
	return removed;
}

/**
 * 登记一个工作区根。
 *
 * 同一根的不同写法按规范化标识去重。
 *
 * @param root - 工作区根路径。
 * @returns 被淘汰的工作区标识。
 */
export function registerWorkspace(root: string): string[] {
	if (root === '') return [];
	const key = nodeId(root);
	if (watchedWorkspaces.has(key)) return [];
	watchedWorkspaces.set(key, root);
	const removed = trimRegistry(watchedWorkspaces, MAX_WATCHED_WORKSPACES);
	notifyDebugChanged();
	return removed;
}

/**
 * 按路径找出它所属的已登记仓库。
 *
 * 前缀比较取最长命中：子模块与工作树各自登记，同一路径归属其中最深的一个。
 *
 * @param path - 任意路径。
 * @returns 所属仓库路径；不在任何已登记仓库内时为 null。
 */
export function repositoryOwningPath(path: string): string | null {
	if (path === '') return null;
	const target = nodeId(path);
	let best: string | null = null;
	let bestLength = -1;
	for (const [key, repo] of watchedRepos) {
		if (target !== key && !target.startsWith(`${key}/`)) continue;
		if (key.length <= bestLength) continue;
		best = repo;
		bestLength = key.length;
	}
	return best;
}

/**
 * 遍历已登记的仓库。
 *
 * @returns 仓库标识与路径的迭代器。
 */
export function registeredRepositories(): IterableIterator<[string, string]> {
	return watchedRepos.entries();
}

/**
 * 遍历已登记的工作区。
 *
 * @returns 工作区标识与根路径的迭代器。
 */
export function registeredWorkspaces(): IterableIterator<[string, string]> {
	return watchedWorkspaces.entries();
}

/**
 * 已登记仓库的条目数。
 *
 * @returns 条目数。
 */
export function repositoryCount(): number {
	return watchedRepos.size;
}

/**
 * 已登记工作区的条目数。
 *
 * @returns 条目数。
 */
export function workspaceCount(): number {
	return watchedWorkspaces.size;
}

/**
 * 声明当前被会话显示的工作区。
 *
 * 同一实例内只有序号更大的一版生效：声明各自成请求，早发的可能后到，套用旧值会让后台扫描
 * 停在客户端已经放弃的集合上。换实例（浏览器重载、另一处页面接上）时序号不可比，直接接受，
 * 否则新实例的首版声明会被旧实例留下的序号挡住，活动集合再也回不到它。
 *
 * @param roots - 工作区根路径；空数组表示当前没有任何会话在屏幕上。
 * @param declaration - 客户端实例标识与该实例内的递增序号；缺省时不做版本比较。
 * @returns 被本次声明排除掉的已登记工作区标识；声明已被更新的版本取代时为空数组。
 */
export function setActiveWorkspaces(
	roots: readonly string[],
	declaration: { readonly owner?: string; readonly sequence?: number } = {},
): string[] {
	const owner = declaration.owner ?? '';
	const sequence = declaration.sequence ?? 0;
	if (owner !== '' && sequence !== 0) {
		if (owner === appliedDeclaration.owner && sequence <= appliedDeclaration.sequence) return [];
		appliedDeclaration = { owner, sequence };
	}
	const next = new Set<string>();
	for (const root of roots) {
		if (root !== '') next.add(nodeId(root));
	}
	activeWorkspaces = next;
	notifyDebugChanged();
	const inactive: string[] = [];
	for (const [key] of watchedWorkspaces) {
		if (!next.has(key)) inactive.push(key);
	}
	return inactive;
}

/**
 * 判定一个工作区是否被会话显示。
 *
 * @param root - 工作区根路径。
 * @returns 客户端尚未声明时恒为 true；声明后按集合判定。
 */
export function isWorkspaceActive(root: string): boolean {
	if (activeWorkspaces === null) return true;
	return activeWorkspaces.has(nodeId(root));
}

/**
 * 清空全部登记。
 *
 * @returns 无。
 */
export function clearRegistry(): void {
	watchedRepos.clear();
	watchedWorkspaces.clear();
	activeWorkspaces = null;
	// 声明版本一并复位：清空之后的下一条声明属于新的登记周期，不该被上一周期挡掉。
	appliedDeclaration = { owner: '', sequence: 0 };
	notifyDebugChanged();
}

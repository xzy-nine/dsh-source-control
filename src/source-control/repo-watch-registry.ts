/**
 * 仓库与工作区的监视登记表。
 *
 * 只存「要监视哪些路径」，不持有扫描实现，因此不依赖任何发现逻辑。监视模块经它登记、发现模块
 * 经它登记扫描目标，两边都不必互相导入。
 *
 * 登记用于两件事：把已解析的路径折算成所属仓库，以及按工作区根发起扫描。
 */
import { nodeId } from './repo-node.js';

/** 同时登记的仓库数上限；超出按登记顺序淘汰最早的。 */
const MAX_WATCHED_REPOS = 32;

/** 同时登记的工作区数上限；超出按登记顺序淘汰最早的。 */
const MAX_WATCHED_WORKSPACES = 8;

/** 仓库标识 -> 仓库路径；工作树与子模块同样登记。 */
const watchedRepos = new Map<string, string>();

/** 工作区标识 -> 工作区根路径。 */
const watchedWorkspaces = new Map<string, string>();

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
	for (const repo of repos) {
		if (repo === '') continue;
		const key = nodeId(repo);
		if (watchedRepos.has(key)) continue;
		watchedRepos.set(key, repo);
	}
	return trimRegistry(watchedRepos, MAX_WATCHED_REPOS);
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
	return trimRegistry(watchedWorkspaces, MAX_WATCHED_WORKSPACES);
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
 * 清空全部登记。
 *
 * @returns 无。
 */
export function clearRegistry(): void {
	watchedRepos.clear();
	watchedWorkspaces.clear();
}

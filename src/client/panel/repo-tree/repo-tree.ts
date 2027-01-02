/**
 * 存储库树的纯函数：可见节点展开、选中持久化。
 *
 * 不依赖 React，便于直接单测；渲染与请求留在 panel 目录。
 */
import { getWorkspace, setWorkspace, type WorkspaceStateKeys } from '../../store/storage.ts';
import { normalizePath, folderNameOf } from '../../shared/path-key.ts';
import type { RepoNode } from '../../shared/types.ts';

/** 工作区键的别名。 */
export type { WorkspaceStateKeys } from '../../store/storage.ts';

/** 可见行：节点与它在树里的嵌套层级。 */
export interface RepoTreeRow {
	readonly node: RepoNode;
	readonly depth: number;
}

/** 带文件夹分组的可见行：文件夹行没有节点，只作为分组标题。 */
export interface RepoFolderRow {
	readonly folder: string;
	readonly depth: number;
	readonly kind: 'folder';
}

/** 按 id 查找节点。 */
export function findNode(nodes: readonly RepoNode[], id: string | null | undefined): RepoNode | null {
	if (id === null || id === undefined) return null;
	for (const node of nodes) {
		if (node.id === id) return node;
		const found = findNode(node.children, id);
		if (found !== null) return found;
	}
	return null;
}

/**
 * 展开为可见行：仅父节点已展开时才带出子节点。
 *
 * 缩进按树的嵌套层级计算，顶层仓库一律对齐，与发现深度无关。
 */
export function flattenVisible(nodes: readonly RepoNode[], expandedIds: ReadonlySet<string>): RepoTreeRow[] {
	const rows: RepoTreeRow[] = [];
	const walk = (list: readonly RepoNode[], level: number): void => {
		for (const node of list) {
			rows.push({ node, depth: level });
			if (node.children.length > 0 && expandedIds.has(node.id)) walk(node.children, level + 1);
		}
	};
	walk(nodes, 0);
	return rows;
}

/** 文件夹分组行的展开键：`folder:<规范化路径>`。 */
export function folderGroupId(folder: string): string {
	return `folder:${normalizePath(folder)}`;
}

/** 文件夹分组的展开键前缀。 */
export const FOLDER_GROUP_PREFIX = 'folder:';

/** 文件夹收纳树的节点：一个目录下的直接仓库与子目录。 */
export interface FolderTreeNode {
	readonly folder: string;
	readonly name: string;
	readonly repos: readonly RepoNode[];
	readonly children: readonly FolderTreeNode[];
}

/**
 * 把一个工作区的多个文件夹组织成目录收纳树。
 *
 * 顶层只保留最外层的文件夹；嵌套在另一个文件夹内的文件夹挂为它的子节点（目录链上只保留
 * 有仓库或子文件夹的分支）。文件夹与仓库的路径按规范化比较。
 *
 * @param groups - 按文件夹分组的顶层仓库。
 * @returns 顶层文件夹节点列表。
 */
export function buildFolderTree(
	groups: readonly { readonly folder: string; readonly nodes: readonly RepoNode[]; readonly error: string | null }[],
): FolderTreeNode[] {
	interface MutableNode {
		readonly folder: string;
		readonly name: string;
		readonly repos: RepoNode[];
		readonly children: MutableNode[];
	}
	const makeNode = (folder: string): MutableNode => ({ folder, name: folderNameOf(folder), repos: [], children: [] });
	// 去重并合并同路径分组。
	const merged = new Map<string, { folder: string; nodes: RepoNode[] }>();
	for (const group of groups) {
		const key = normalizePath(group.folder);
		if (key === '') continue;
		const existing = merged.get(key);
		if (existing === undefined) merged.set(key, { folder: group.folder, nodes: [...group.nodes] });
		else existing.nodes.push(...group.nodes);
	}
	const items = [...merged.entries()].sort((left, right) => left[0].localeCompare(right[0]));
	// 每个文件夹的最长父文件夹。
	const parentOf = new Map<string, string | null>();
	for (const [key] of items) {
		let best: string | null = null;
		for (const [candidate] of items) {
			if (candidate === key) continue;
			if (key.startsWith(`${candidate}/`) && (best === null || candidate.length > best.length)) best = candidate;
		}
		parentOf.set(key, best);
	}
	const nodes = new Map<string, MutableNode>();
	const roots: MutableNode[] = [];
	const ensureNode = (key: string, folder: string): MutableNode => {
		const existing = nodes.get(key);
		if (existing !== undefined) return existing;
		const created = makeNode(folder);
		nodes.set(key, created);
		return created;
	};
	for (const [key, item] of items) {
		const node = ensureNode(key, item.folder);
		node.repos.push(...item.nodes);
		const parentKey = parentOf.get(key) ?? null;
		if (parentKey === null) {
			roots.push(node);
			continue;
		}
		const parentFolder = merged.get(parentKey)?.folder ?? parentKey;
		const parentNode = ensureNode(parentKey, parentFolder);
		// 补齐父到子之间的中间目录。
		const relative = item.folder.slice(parentFolder.length).replace(/^[/\\]+/, '');
		const segments = relative.split(/[/\\]+/).filter((segment) => segment !== '');
		let current = parentNode;
		let currentKey = parentKey;
		for (let index = 0; index < segments.length - 1; index += 1) {
			const folderPath = `${current.folder.replace(/[/\\]+$/, '')}/${segments.slice(0, index + 1).join('/')}`;
			const childKey = normalizePath(folderPath);
			let child = nodes.get(childKey);
			if (child === undefined) {
				child = makeNode(folderPath);
				nodes.set(childKey, child);
				current.children.push(child);
			}
			current = child;
			currentKey = childKey;
		}
		if (currentKey !== key) {
			// node 可能已在中间目录创建时被建过，但尚未挂接。
			if (!current.children.some((child) => normalizePath(child.folder) === key)) current.children.push(node);
		} else if (currentKey !== parentKey) {
			// 理论上不会发生：item 的父是 parentKey。
		}
	}
	const sort = (list: MutableNode[]): void => {
		list.sort((left, right) => left.folder.localeCompare(right.folder));
		for (const item of list) sort(item.children);
	};
	sort(roots);
	return roots;
}

/** 收集文件夹收纳树里的全部文件夹分组 id。 */
export function folderIdsOfTree(tree: readonly FolderTreeNode[]): string[] {
	const ids: string[] = [];
	const walk = (folders: readonly FolderTreeNode[]): void => {
		for (const folder of folders) {
			ids.push(folderGroupId(folder.folder));
			walk(folder.children);
		}
	};
	walk(tree);
	return ids;
}

/** 文件夹收纳树的可见行：文件夹节点与仓库节点。 */
export type FolderTreeRow =
	| { readonly kind: 'folder'; readonly folder: string; readonly node: null; readonly depth: number; readonly key: string }
	| { readonly kind: 'repo'; readonly folder: string | null; readonly node: RepoNode; readonly depth: number; readonly key: string };

/**
 * 按文件夹收纳树展开为可见行：文件夹行按展开集合决定是否带出子项，仓库行带出工作树与子模块。
 *
 * 全部仓库位于同一个文件夹节点（含只有一个仓库）时不生成文件夹行，直接列出仓库行；
 * 仓库分布在两个及以上文件夹节点时才显示文件夹分组。
 *
 * @param tree - 文件夹收纳树。
 * @param expandedIds - 已展开的节点或文件夹分组 id。
 * @returns 可见行。
 */
export function flattenFolderTree(tree: readonly FolderTreeNode[], expandedIds: ReadonlySet<string>): FolderTreeRow[] {
	const rows: FolderTreeRow[] = [];
	const walkRepos = (repos: readonly RepoNode[], folder: string | null, level: number): void => {
		for (const node of repos) {
			rows.push({ kind: 'repo', folder, node, depth: level, key: node.id });
			if (node.children.length > 0 && expandedIds.has(node.id)) {
				walkRepos(node.children, folder, level + 1);
			}
		}
	};
	const holders: FolderTreeNode[] = [];
	const pending: FolderTreeNode[] = [...tree];
	while (pending.length > 0) {
		const folder = pending.pop() as FolderTreeNode;
		if (folder.repos.length > 0) holders.push(folder);
		pending.push(...folder.children);
	}
	if (holders.length === 0) return [];
	if (holders.length === 1) {
		const only = holders[0];
		walkRepos(only.repos, only.folder, 0);
		return rows;
	}
	const walkFolders = (folders: readonly FolderTreeNode[], level: number): void => {
		for (const folder of folders) {
			const id = folderGroupId(folder.folder);
			const open = expandedIds.has(id);
			rows.push({ kind: 'folder', folder: folder.folder, node: null, depth: level, key: id });
			if (!open) continue;
			walkRepos(folder.repos, folder.folder, level + 1);
			walkFolders(folder.children, level + 1);
		}
	};
	walkFolders(tree, 0);
	return rows;
}


/**
 * 在树里按判据找第一个命中的节点。
 *
 * 命中返回该节点；给了 `trail` 时沿途记下祖先链（由近及远，不含命中节点自身）。
 * 查找不跨入命中节点的子树。
 */
function walkFor(nodes: readonly RepoNode[], matches: (node: RepoNode) => boolean, trail: string[] | null): RepoNode | null {
	for (const node of nodes) {
		if (matches(node)) return node;
		const found = walkFor(node.children, matches, trail);
		if (found !== null) {
			if (trail !== null) trail.push(node.id);
			return found;
		}
	}
	return null;
}

/** 取节点自身与其祖先的 id。 */
export function ancestryOf(nodes: readonly RepoNode[], id: string): string[] {
	const trail: string[] = [];
	if (walkFor(nodes, (node) => node.id === id, trail) === null) return [];
	return [...trail].reverse().concat(id);
}

/** 按 id 去重同一层的节点，并递归处理子节点。 */
export function dedupeNodes(nodes: readonly RepoNode[]): RepoNode[] {
	if (!Array.isArray(nodes)) return [];
	const seen = new Set<string>();
	const out: RepoNode[] = [];
	for (const candidate of nodes as readonly unknown[]) {
		if (candidate === null || typeof candidate !== 'object') continue;
		const node = candidate as RepoNode;
		const id: unknown = node.id;
		if (typeof id === 'string' && id !== '') {
			if (seen.has(id)) continue;
			seen.add(id);
		}
		const previous = node.children;
		const children = dedupeNodes(previous);
		out.push(children.length === previous.length ? node : { ...node, children });
	}
	return out;
}

/** 把已补齐的工作树与子模块挂回浅层节点。 */
export function attachChildren(nodes: readonly RepoNode[], childrenByPath: ReadonlyMap<string, RepoNode[]>): RepoNode[] {
	const merged = nodes.map((node) => {
		if (node.children.length > 0) return node;
		const children = childrenByPath.get(node.path);
		return children === undefined ? node : { ...node, children };
	});
	return dedupeNodes(merged);
}

/** 在树里按路径查找节点。 */
export function findNodeByPath(nodes: readonly RepoNode[], path: string | null | undefined): RepoNode | null {
	const target = normalizePath(path);
	if (target === '') return null;
	return walkFor(nodes, (node) => normalizePath(node.path) === target, null);
}

/** 选出初始选中节点：持久化命中优先，其次是主目录自身，最后取第一个仓库。 */
export function selectInitial(nodes: readonly RepoNode[], cwd: string | null | undefined, restoredId: string | null | undefined): RepoNode | null {
	const restored = findNode(nodes, restoredId);
	if (restored !== null) return restored;
	const target = normalizePath(cwd);
	if (target !== '') {
		for (const node of nodes) {
			if (normalizePath(node.path) === target) return node;
		}
	}
	return nodes[0] ?? null;
}

/** 规划一次发现结果落地后的选中。 */
export function planSelection(nodes: readonly RepoNode[], cwd: string | null | undefined, restoredId: string | null | undefined): { selectedId: string | null; pendingId: string | null } {
	const initial = selectInitial(nodes, cwd, restoredId);
	const selectedId = initial === null ? null : initial.id;
	const pendingId = restoredId !== null && restoredId !== undefined && selectedId !== restoredId ? restoredId : null;
	return { selectedId, pendingId };
}

/** 在补齐后的树里认领待认领的选中节点。 */
export function claimPendingSelection(nodes: readonly RepoNode[], pendingId: string | null | undefined): RepoNode | null {
	if (pendingId === null || pendingId === undefined) return null;
	return findNode(nodes, pendingId);
}

/** 读取一个工作区持久化的选中节点。 */
export function loadSelection(cwd: string | WorkspaceStateKeys | null | undefined): string | null {
	return getWorkspace(cwd ?? '').selectedRepo;
}

/** 写入一个工作区选中的节点 id。 */
export function saveSelection(cwd: string | WorkspaceStateKeys | null | undefined, id: string | null): void {
	setWorkspace(cwd ?? '', { selectedRepo: id });
}

/** 读取一个工作区持久化的展开集合。 */
export function loadExpanded(cwd: string | WorkspaceStateKeys | null | undefined): Set<string> {
	return new Set(getWorkspace(cwd ?? '').expandedRepos);
}

/** 写入一个工作区的展开集合。 */
export function saveExpanded(cwd: string | WorkspaceStateKeys | null | undefined, ids: Iterable<string>): void {
	setWorkspace(cwd ?? '', { expandedRepos: [...ids] });
}
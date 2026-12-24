/**
 * 存储库树的纯函数：可见节点展开、选中持久化。
 *
 * 不依赖 React，便于直接单测；渲染与请求留在 panel 目录。
 */
import { getWorkspace, setWorkspace } from '../../store/storage.ts';
import { normalizePath } from '../../shared/path-key.ts';
import type { RepoNode } from '../../shared/types.ts';

/** 可见行：节点与它在树里的嵌套层级。 */
export interface RepoTreeRow {
	readonly node: RepoNode;
	readonly depth: number;
}

/**
 * 按 id 查找节点。
 *
 * @param {object[]} nodes - 仓库节点列表。
 * @param {string|null} id - 节点 id。
 * @returns {object|null} 命中的节点。
 */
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
 *
 * @param {object[]} nodes - 仓库节点列表。
 * @param {Set<string>} expandedIds - 已展开的节点 id。
 * @returns {Array<object>} { node, depth } 行序列。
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

/**
 * 在树里按判据找第一个命中的节点。
 *
 * 命中返回该节点；给了 `trail` 时沿途记下祖先链（由近及远，不含命中节点自身）。
 * 查找不跨入命中节点的子树。
 *
 * @param nodes - 仓库节点列表。
 * @param matches - 命中判据。
 * @param trail - 祖先记录数组，按由近及远压入；不收集时传 null。
 * @returns 命中的节点；没有命中时为 null。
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

/**
 * 取节点自身与其祖先的 id。
 *
 * @param {object[]} nodes - 仓库节点列表。
 * @param {string} id - 目标节点 id。
 * @returns {string[]} 从根到目标的 id 序列；未命中时为空。
 */
export function ancestryOf(nodes: readonly RepoNode[], id: string): string[] {
	const trail: string[] = [];
	if (walkFor(nodes, (node) => node.id === id, trail) === null) return [];
	// trail 由近及远；对外按从根到目标排列，目标自身排最后。
	return [...trail].reverse().concat(id);
}

/**
 * 按 id 去重同一层的节点，并递归处理子节点。
 *
 * 路径是节点身份：同一路径在同一层出现两次只会画成两行，点击其中一行与另一行无法区分。
 * 宿主按路径枚举，重复来自 `.gitmodules` 里同路径的多条声明与两轮补齐结果的叠加，因此在
 * 合流处按 id 收敛，而不是在渲染时跳过。
 *
 * 内容未变的节点保持原引用：仓库行按节点对象记忆化，整体重建会让所有行重渲染。
 *
 * @param {object[]} nodes - 待去重的节点。
 * @returns {object[]} 保留首次出现的节点。
 */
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

/**
 * 把已补齐的工作树与子模块挂回浅层节点。
 *
 * 浅层发现只产出顶层仓库节点；补齐结果按仓库路径另行保存，两者在此合流。按路径而不是按
 * 上一轮节点取用，因此：
 * - 后台纠正用新的浅层节点整棵替换时，已补齐的 children 不会丢；
 * - 重新扫描时清掉保存的补齐结果即可让 children 变空，已删除的工作树不会残留。
 *
 * 没有保存记录的仓库按浅层节点原样返回（children 为空）；已带 children 的节点原样采用。
 * 合流后整体按 id 去重，见 {@link dedupeNodes}。
 *
 * @param {object[]} nodes - 本次发现得到的节点。
 * @param {Map<string, object[]>} childrenByPath - 仓库路径 -> 已补齐的 children。
 * @returns {object[]} 挂好 children 的节点。
 */
export function attachChildren(nodes: readonly RepoNode[], childrenByPath: ReadonlyMap<string, RepoNode[]>): RepoNode[] {
	const merged = nodes.map((node) => {
		if (node.children.length > 0) return node;
		const children = childrenByPath.get(node.path);
		return children === undefined ? node : { ...node, children };
	});
	return dedupeNodes(merged);
}

/**
 * 在树里按路径查找节点。
 *
 * @param {object[]} nodes - 仓库节点列表。
 * @param {string|null} path - 目标路径。
 * @returns {object|null} 命中的节点；不存在时为 null。
 */
export function findNodeByPath(nodes: readonly RepoNode[], path: string | null | undefined): RepoNode | null {
	const target = normalizePath(path);
	if (target === '') return null;
	return walkFor(nodes, (node) => normalizePath(node.path) === target, null);
}
/**
 * 选出初始选中节点：持久化命中优先，其次是工作区根自身，最后取第一个仓库。
 *
 * @param {object[]} nodes - 仓库节点列表。
 * @param {string|null} cwd - 会话工作区路径。
 * @param {string|null} restoredId - 持久化的节点 id。
 * @returns {object|null} 选中节点。
 */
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

/**
 * 规划一次发现结果落地后的选中。
 *
 * 持久化选中的可能是工作树或子模块，而浅层树里没有这些节点，`selectInitial` 只能回退成第一个
 * 仓库。此时把原 id 作为「待认领」一并返回，等补齐出该节点后再改回选中。
 *
 * @param {object[]} nodes - 挂好 children 的节点列表。
 * @param {string|null} cwd - 会话工作区路径。
 * @param {string|null} restoredId - 持久化的节点 id。
 * @returns {{ selectedId: string|null, pendingId: string|null }} 选中 id 与待认领 id。
 */
export function planSelection(nodes: readonly RepoNode[], cwd: string | null | undefined, restoredId: string | null | undefined): { selectedId: string | null; pendingId: string | null } {
	const initial = selectInitial(nodes, cwd, restoredId);
	const selectedId = initial === null ? null : initial.id;
	const pendingId = restoredId !== null && restoredId !== undefined && selectedId !== restoredId ? restoredId : null;
	return { selectedId, pendingId };
}

/**
 * 在补齐后的树里认领待认领的选中节点。
 *
 * @param {object[]} nodes - 挂好 children 的节点列表。
 * @param {string|null} pendingId - 待认领的节点 id。
 * @returns {object|null} 命中的节点；仍不存在时为 null。
 */
export function claimPendingSelection(nodes: readonly RepoNode[], pendingId: string | null | undefined): RepoNode | null {
	if (pendingId === null || pendingId === undefined) return null;
	return findNode(nodes, pendingId);
}

/**
 * 读取一个工作区持久化的选中节点。
 *
 * @param {string|null} cwd - 工作区根路径。
 * @returns {string|null} 节点 id。
 */
export function loadSelection(cwd: string | null | undefined): string | null {
	return getWorkspace(cwd ?? '').selectedRepo;
}

/**
 * 写入一个工作区选中的节点 id。
 *
 * @param {string|null} cwd - 工作区根路径。
 * @param {string|null} id - 节点 id。
 * @returns {void}
 */
export function saveSelection(cwd: string | null | undefined, id: string | null): void {
	setWorkspace(cwd ?? '', { selectedRepo: id });
}

/**
 * 读取一个工作区持久化的展开集合。
 *
 * @param {string|null} cwd - 工作区根路径。
 * @returns {Set<string>} 节点 id 集合。
 */
export function loadExpanded(cwd: string | null | undefined): Set<string> {
	return new Set(getWorkspace(cwd ?? '').expandedRepos);
}

/**
 * 写入一个工作区的展开集合。
 *
 * @param {string|null} cwd - 工作区根路径。
 * @param {Set<string>} ids - 节点 id 集合。
 * @returns {void}
 */
export function saveExpanded(cwd: string | null | undefined, ids: Iterable<string>): void {
	setWorkspace(cwd ?? '', { expandedRepos: [...ids] });
}

/**
 * 仓库发现：按会话工作区呈现仓库树，树由预加载模块取数并发布。
 *
 * 取数在插件激活时即按会话工作区后台启动（见 ./repo-preload.ts），因此面板打开时通常已有
 * 可直接呈现的树；本 hook 只订阅快照、维护选中与展开，并在挂载时请求一次后台重取。
 */
import React from 'react';
import {
	dropWorkspace, getWorkspaceSnapshot, preloadWorkspace, refreshWorkspace, rescanWorkspace, subscribeWorkspace,
	type WorkspaceSnapshot,
} from './repo-preload.ts';
import {
	ancestryOf, claimPendingSelection, findNode, flattenVisible, loadExpanded, loadSelection,
	planSelection, saveExpanded, saveSelection,
} from './repo-tree.ts';
import { mapsEqual } from '../../shared/cache.ts';
import { toggleIn } from '../../shared/set-ops.ts';
import type { RepoNode, RepoSync } from '../../shared/types.ts';
import { t } from '../../i18n.ts';

/** 仓库发现 hook 的入参。 */
export interface UseReposOptions {
	/** 工作区根路径；没有工作区时为 undefined。选中与展开以此分键持久化。 */
	readonly cwd: string | undefined;
}

/** 仓库发现 hook 的返回值。 */
export interface UseReposResult {
	/** 仓库节点列表。 */
	readonly repoNodes: RepoNode[];
	/** 树状态。 */
	readonly treeStatus: 'loading' | 'ready' | 'empty' | 'error';
	/** 扫描上限等提示；无提示为 null。 */
	readonly treeNote: string | null;
	/** 选中节点 id。 */
	readonly selectedId: string | null;
	/** 已展开节点 id。 */
	readonly expandedIds: ReadonlySet<string>;
	/** 可见行。 */
	readonly visibleRows: Array<{ node: RepoNode; depth: number }>;
	/** 每个节点的领先/落后。 */
	readonly syncById: ReadonlyMap<string, RepoSync>;
	/** 选中节点。 */
	readonly selectedNode: RepoNode | null;
	/** 选中一个节点并持久化。 */
	readonly selectNode: (node: RepoNode) => void;
	/** 展开或收起一个节点。 */
	readonly toggleNode: (node: RepoNode) => void;
	/** 选中节点 id 的写入器。 */
	readonly setSelectedId: React.Dispatch<React.SetStateAction<string | null>>;
	/** 记录某个节点的领先/落后。 */
	readonly setSyncById: React.Dispatch<React.SetStateAction<Map<string, RepoSync>>>;
	/** 重新扫描仓库树；克隆出新仓库后调用。 */
	readonly rescan: () => void;
	/** 按最新结构重取仓库树，不清空已显示的树；结构事件命中时调用。 */
	readonly refreshTree: () => void;
	/** 用户主动刷新仓库树：完整扫描并按新结构重新枚举，不清空已显示的树。 */
	readonly rescanTree: () => void;
	/** 仓库树是否正在取数；标题栏据此给出进行中指示。 */
	readonly treeRefreshing: boolean;
}

/**
 * 两条领先/落后记录是否相等。
 *
 * @param left - 左侧记录。
 * @param right - 右侧记录。
 * @returns 分支、上游与领先/落后都相同时为 true。
 */
function syncEqual(left: RepoSync, right: RepoSync): boolean {
	return left.branch === right.branch && left.upstream === right.upstream
		&& left.ahead === right.ahead && left.behind === right.behind;
}

/**
 * 取树状态。
 *
 * @param snapshot - 工作区快照；未预加载时为 null。
 * @param hasWorkspace - 会话是否有工作区。
 * @returns 树状态。
 */
function treeStatusOf(
	snapshot: WorkspaceSnapshot | null,
	hasWorkspace: boolean,
): 'loading' | 'ready' | 'empty' | 'error' {
	if (!hasWorkspace) return 'empty';
	if (snapshot === null || snapshot.status === 'loading') return 'loading';
	if (snapshot.status === 'error') return 'error';
	return snapshot.nodes.length === 0 ? 'empty' : 'ready';
}

/**
 * 取树的提示文本。
 *
 * @param snapshot - 工作区快照；未预加载时为 null。
 * @returns 提示文本；无提示为 null。
 */
function noteOf(snapshot: WorkspaceSnapshot | null): string | null {
	if (snapshot === null) return null;
	if (snapshot.status === 'error') return snapshot.error;
	return snapshot.truncated ? t("已达到扫描上限，仅显示部分仓库") : null;
}

/**
 * 加载仓库树并订阅其更新。
 *
 * @param options - 见 {@link UseReposOptions}。
 * @returns 树状态与操作。
 */
export function useRepos({ cwd }: UseReposOptions): UseReposResult {
	const hasWorkspace = cwd !== undefined;
	const initial = hasWorkspace ? getWorkspaceSnapshot(cwd) : null;
	const [repoNodes, setRepoNodes] = React.useState<RepoNode[]>(() => initial?.nodes ?? []);
	const [treeStatus, setTreeStatus] = React.useState<'loading' | 'ready' | 'empty' | 'error'>(
		() => treeStatusOf(initial, hasWorkspace),
	);
	const [treeNote, setTreeNote] = React.useState<string | null>(() => noteOf(initial));
	const [treeRefreshing, setTreeRefreshing] = React.useState<boolean>(() => initial?.refreshing === true);
	const [selectedId, setSelectedId] = React.useState<string | null>(null);
	const [expandedIds, setExpandedIds] = React.useState<Set<string>>(() => loadExpanded(cwd ?? null));
	const [syncById, setSyncById] = React.useState<Map<string, RepoSync>>(
		() => new Map(initial?.syncById ?? []),
	);
	/** 重新扫描序号：作为订阅 effect 的依赖，克隆出新仓库后据此重取。 */
	const [scanSeq, setScanSeq] = React.useState(0);
	/**
	 * 待认领的持久化选中 id。
	 *
	 * 持久化选中的可能是工作树或子模块，而浅层树里没有这些节点：首次发现只能回退成第一个仓库。
	 * 补齐完成后据此把选中改回原节点；用户在此期间手动选过则作废（见 selectNode）。
	 */
	const pendingSelectionRef = React.useRef<string | null>(null);
	/** 已应用过的发现代次：代次变化时才重算选中与展开。 */
	const revisionRef = React.useRef<number>(-1);

	React.useEffect(() => {
		if (!hasWorkspace) {
			setRepoNodes([]);
			setTreeStatus('empty');
			setTreeNote(null);
			setTreeRefreshing(false);
			revisionRef.current = -1;
			pendingSelectionRef.current = null;
			return undefined;
		}
		const root = cwd;
		revisionRef.current = -1;

		/**
		 * 展开目标节点的祖先链；目标为 null 时不动。
		 *
		 * 选中行必须连同祖先一起展开才可见，两条选路（重新发现与认领待选）都要做这一件事。
		 *
		 * @param nodes - 仓库节点列表。
		 * @param id - 目标节点 id；null 表示没有选中项。
		 * @returns 无。
		 */
		const expandAncestors = (nodes: readonly RepoNode[], id: string | null): void => {
			if (id === null) return;
			setExpandedIds((previous) => {
				const next = new Set(previous);
				for (const ancestor of ancestryOf(nodes, id)) next.add(ancestor);
				return next;
			});
		};

		/**
		 * 应用一份快照。
		 *
		 * 发现代次变化时重算选中与展开（持久化选中的工作树在浅层树里找不到，只能先回退）；
		 * 代次未变（补齐或领先/落后更新）时保持选中，只认领补齐后才出现的持久化选中。
		 *
		 * @param snapshot - 工作区快照。
		 * @returns 无。
		 */
		const apply = (snapshot: WorkspaceSnapshot): void => {
			setRepoNodes(snapshot.nodes);
			setTreeStatus(treeStatusOf(snapshot, true));
			setTreeNote(noteOf(snapshot));
			setTreeRefreshing(snapshot.refreshing);
			/*
			 * 按节点合并，不整表替换：快照可能只带部分仓库的同步值（按仓库重取时只发布一条），
			 * 整表替换会把其余行抹掉。节点已不在树里的条目随节点一起丢弃，避免残留。
			 */
			setSyncById((previous) => {
				const alive = new Set<string>();
				const collect = (nodes: readonly RepoNode[]): void => {
					for (const node of nodes) {
						alive.add(node.id);
						collect(node.children);
					}
				};
				collect(snapshot.nodes);
				const next = new Map<string, RepoSync>();
				for (const [id, sync] of previous) if (alive.has(id)) next.set(id, sync);
				for (const [id, sync] of snapshot.syncById) next.set(id, sync);
				// 内容未变时保持原引用：仓库行按该映射记忆化。
				return mapsEqual(previous, next, syncEqual) ? previous : next;
			});
			if (snapshot.discoveryRevision !== revisionRef.current) {
				revisionRef.current = snapshot.discoveryRevision;
				const plan = planSelection(snapshot.nodes, root, loadSelection(cwd));
				pendingSelectionRef.current = plan.pendingId;
				const selected = findNode(snapshot.nodes, plan.selectedId);
				setSelectedId(selected === null ? null : selected.id);
				expandAncestors(snapshot.nodes, selected === null ? null : selected.id);
				return;
			}
			const restored = claimPendingSelection(snapshot.nodes, pendingSelectionRef.current);
			if (restored === null) return;
			pendingSelectionRef.current = null;
			setSelectedId(restored.id);
			expandAncestors(snapshot.nodes, restored.id);
		};

		/*
		 * 已有结果时后台重取一次；尚未开始时直接启动。
		 *
		 * 重取受预加载模块的冷却约束：同一工作区的多个会话面板各自挂载时不重复做全目录扫描，
		 * 也不会互相中止在途取数。
		 */
		preloadWorkspace(root, getWorkspaceSnapshot(root) === null ? {} : { force: true });
		const current = getWorkspaceSnapshot(root);
		if (current !== null) apply(current);
		return subscribeWorkspace(root, () => {
			const snapshot = getWorkspaceSnapshot(root);
			if (snapshot !== null) apply(snapshot);
		});
	}, [cwd, hasWorkspace, scanSeq]);

	/**
	 * 重新扫描仓库树。
	 *
	 * 预加载状态一并重置：工作树与子模块可能已被增删，重新枚举才会反映变化。条目与订阅者保留，
	 * 因此重置后显式请求一次取数；`scanSeq` 递增会重跑订阅 effect，在途时新请求被复用。
	 */
	const rescan = React.useCallback(() => {
		if (cwd === undefined) return;
		dropWorkspace(cwd);
		preloadWorkspace(cwd);
		setSyncById(new Map());
		revisionRef.current = -1;
		pendingSelectionRef.current = null;
		setScanSeq((previous) => previous + 1);
	}, [cwd]);

	/**
	 * 按最新结构重取仓库树，不清空已显示的树。
	 *
	 * 供结构事件（工作树或子模块增删）使用：`rescan` 会先发布空树，连续的结构事件会让仓库区
	 * 反复闪回占位。这里保留现有节点，只作废补齐结果后重取；在途复用的判据由预加载模块负责。
	 */
	const refreshTree = React.useCallback(() => {
		if (cwd === undefined) return;
		refreshWorkspace(cwd);
	}, [cwd]);

	/**
	 * 用户主动刷新仓库树。
	 *
	 * 与 {@link refreshTree} 不同之处在于绕开持久化的仓库位置做完整扫描，因此仓库被移动、改过名
	 * 或 `.gitmodules` 改过之后，点一次即可按磁盘现状重建。不清空已显示的树：取数期间界面继续
	 * 显示上一轮结果，新结果到达后替换。
	 */
	const rescanTree = React.useCallback(() => {
		if (cwd === undefined) return;
		rescanWorkspace(cwd);
	}, [cwd]);

	/** 选中一个仓库节点并持久化。 */
	const selectNode = React.useCallback((node: RepoNode) => {
		// 用户手动选中即作废待认领的持久化选中，避免补齐后把选中改回去。
		pendingSelectionRef.current = null;
		setSelectedId((previous) => {
			if (node.id === previous) return previous;
			saveSelection(cwd ?? null, node.id);
			return node.id;
		});
	}, [cwd]);

	/** 展开或收起一个仓库节点。 */
	const toggleNode = React.useCallback((node: RepoNode) => {
		setExpandedIds((previous) => {
			const next = toggleIn(previous, node.id);
			saveExpanded(cwd ?? null, next);
			return next;
		});
	}, [cwd]);

	const visibleRows = React.useMemo(() => flattenVisible(repoNodes, expandedIds), [repoNodes, expandedIds]);
	const selectedNode = React.useMemo(() => {
		if (selectedId === null) return null;
		const find = (list: readonly RepoNode[]): RepoNode | null => {
			for (const node of list) {
				if (node.id === selectedId) return node;
				const found = find(node.children);
				if (found !== null) return found;
			}
			return null;
		};
		return find(repoNodes);
	}, [repoNodes, selectedId]);

	return {
		repoNodes, treeStatus, treeNote, selectedId, expandedIds, visibleRows, syncById, selectedNode,
		selectNode, toggleNode, setSelectedId, setSyncById, rescan, refreshTree, rescanTree, treeRefreshing,
	};
}

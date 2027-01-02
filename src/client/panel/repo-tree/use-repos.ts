/**
 * 仓库发现：按会话工作区范围呈现仓库树，树由预加载模块取数并发布。
 *
 * 取数在插件激活时即按会话工作区范围后台启动（见 ./repo-preload.ts），因此面板打开时通常已有
 * 可直接呈现的树；本 hook 只订阅快照、维护选中与展开，并在挂载时请求一次后台重取。
 */
import React from 'react';
import {
	dropWorkspace, getWorkspaceSnapshot, preloadWorkspace, refreshWorkspace, rescanWorkspace, subscribeWorkspace,
	type WorkspaceSnapshot,
} from './repo-preload.ts';
import {
	ancestryOf, buildFolderTree, claimPendingSelection, findNode, flattenVisible, folderIdsOfTree,
	loadExpanded, loadSelection, planSelection, saveExpanded, saveSelection,
} from './repo-tree.ts';
import { mapsEqual } from '../../shared/cache.ts';
import { toggleIn } from '../../shared/set-ops.ts';
import type { RepoNode, RepoSync } from '../../shared/types.ts';
import type { WorkspaceStateKeys } from '../../store/storage.ts';
import { t } from '../../i18n.ts';

/** 仓库发现 hook 的入参。 */
export interface UseReposOptions {
	/** 工作区键（有工作区 id 时为 id，否则为路径）；没有工作区时为 undefined。 */
	readonly workspaceKey?: string | undefined;
	/** 工作区文件夹列表，顺序与主目录在前；单目录时为空，按 workspaceKey 作为唯一文件夹。 */
	readonly folders?: readonly string[] | undefined;
	/** 主目录；缺省取 folders 第一个或 workspaceKey。 */
	readonly mainFolder?: string | undefined;
	/** 兼容字段：旧调用方只传单个工作区根路径。 */
	readonly cwd?: string | undefined;
}

/** 仓库发现 hook 的返回值。 */
export interface UseReposResult {
	/** 仓库节点列表（合并去重后的顶层节点）。 */
	readonly repoNodes: RepoNode[];
	/** 按文件夹分组的顶层仓库节点。 */
	readonly folderGroups: readonly { readonly folder: string; readonly nodes: readonly RepoNode[]; readonly error: string | null }[];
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
	/** 展开或收起一个文件夹分组。 */
	readonly toggleFolder: (folder: string, id: string) => void;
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

/** 两条领先/落后记录是否相等。 */
function syncEqual(left: RepoSync, right: RepoSync): boolean {
	return left.branch === right.branch && left.upstream === right.upstream
		&& left.ahead === right.ahead && left.behind === right.behind;
}

/** 取树状态。 */
function treeStatusOf(
	snapshot: WorkspaceSnapshot | null,
	hasWorkspace: boolean,
): 'loading' | 'ready' | 'empty' | 'error' {
	if (!hasWorkspace) return 'empty';
	if (snapshot === null || snapshot.status === 'loading') return 'loading';
	if (snapshot.status === 'error' && snapshot.nodes.length === 0) return 'error';
	return snapshot.nodes.length === 0 ? 'empty' : 'ready';
}

/** 取树的提示文本。 */
function noteOf(snapshot: WorkspaceSnapshot | null): string | null {
	if (snapshot === null) return null;
	if (snapshot.status === 'error' && snapshot.error !== null) return snapshot.error;
	if (snapshot.nodes.length === 0 && snapshot.groups.some((group) => group.error !== null)) {
		return snapshot.groups.find((group) => group.error !== null)?.error ?? null;
	}
	return snapshot.truncated ? t("已达到扫描上限，仅显示部分仓库") : null;
}

/** 由入参构造预加载范围。 */
function scopeOf({ workspaceKey, folders, mainFolder, cwd }: UseReposOptions): { key: string; folders: string[]; mainFolder: string } | null {
	const list = (folders ?? (cwd === undefined ? [] : [cwd])).filter((folder) => typeof folder === 'string' && folder !== '');
	const main = typeof mainFolder === 'string' && mainFolder !== '' ? mainFolder : (list[0] ?? '');
	const key = typeof workspaceKey === 'string' && workspaceKey !== '' ? workspaceKey : main;
	if (key === '' && list.length === 0) return null;
	return { key, folders: list.length > 0 ? list : [main], mainFolder: main };
}

/**
 * 加载仓库树并订阅其更新。
 *
 * @param options - 见 {@link UseReposOptions}。
 * @returns 树状态与操作。
 */
export function useRepos(options: UseReposOptions): UseReposResult {
	const scope = scopeOf(options);
	const hasWorkspace = scope !== null;
	const workspaceKey = scope?.key;
	const foldersKey = (scope?.folders ?? []).join('\u0000');
	const mainFolder = scope?.mainFolder ?? '';
	const keys: WorkspaceStateKeys = { primary: workspaceKey ?? '', legacy: mainFolder !== '' && mainFolder !== workspaceKey ? [mainFolder] : [] };
	const scopeFolders = scope === null ? [] : scope.folders;
	const initial = hasWorkspace ? getWorkspaceSnapshot({ key: workspaceKey ?? '', folders: scopeFolders, mainFolder }) : null;
	const [repoNodes, setRepoNodes] = React.useState<RepoNode[]>(() => initial?.nodes ?? []);
	const [folderGroups, setFolderGroups] = React.useState<WorkspaceSnapshot['groups']>(() => initial?.groups ?? []);
	const [treeStatus, setTreeStatus] = React.useState<'loading' | 'ready' | 'empty' | 'error'>(
		() => treeStatusOf(initial, hasWorkspace),
	);
	const [treeNote, setTreeNote] = React.useState<string | null>(() => noteOf(initial));
	const [treeRefreshing, setTreeRefreshing] = React.useState<boolean>(() => initial?.refreshing === true);
	const [selectedId, setSelectedId] = React.useState<string | null>(null);
	const [expandedIds, setExpandedIds] = React.useState<Set<string>>(() => loadExpanded(keys.primary === '' ? null : keys));
	const [syncById, setSyncById] = React.useState<Map<string, RepoSync>>(
		() => new Map(initial?.syncById ?? []),
	);
	/** 重新扫描序号：作为订阅 effect 的依赖，克隆出新仓库后据此重取。 */
	const [, setScanSeq] = React.useState(0);
	/** 待认领的持久化选中 id。 */
	const pendingSelectionRef = React.useRef<string | null>(null);
	/** 已应用过的发现代次：代次变化时才重算选中与展开。 */
	const revisionRef = React.useRef<number>(-1);
	/** 已记录的文件夹分组 id：首次出现的分组加入展开集合，已折叠的分组保持折叠。 */
	const knownFolderIdsRef = React.useRef<Set<string>>(new Set());
	const selectionKeys = React.useMemo<WorkspaceStateKeys>(() => ({ primary: workspaceKey ?? '', legacy: mainFolder !== '' && mainFolder !== workspaceKey ? [mainFolder] : [] }), [workspaceKey, mainFolder]);
	const preloadScope = React.useMemo(() => ({ key: workspaceKey ?? '', folders: foldersKey === '' ? [] : foldersKey.split('\u0000'), mainFolder }), [workspaceKey, foldersKey, mainFolder]);
	/** 切换展开集合里的一个 id 并持久化。 */
	const toggleExpanded = React.useCallback((id: string): void => {
		setExpandedIds((previous) => {
			const next = toggleIn(previous, id);
			saveExpanded(selectionKeys, next);
			return next;
		});
	}, [selectionKeys]);

	React.useEffect(() => {
		if (!hasWorkspace || workspaceKey === undefined) {
			setRepoNodes([]);
			setFolderGroups([]);
			setTreeStatus('empty');
			setTreeNote(null);
			setTreeRefreshing(false);
			revisionRef.current = -1;
			pendingSelectionRef.current = null;
			return undefined;
		}
		revisionRef.current = -1;
		const expandAncestors = (nodes: readonly RepoNode[], id: string | null): void => {
			if (id === null) return;
			setExpandedIds((previous) => {
				const next = new Set(previous);
				for (const ancestor of ancestryOf(nodes, id)) next.add(ancestor);
				return next;
			});
		};
		const apply = (snapshot: WorkspaceSnapshot): void => {
			setRepoNodes(snapshot.nodes);
			setFolderGroups(snapshot.groups);
			const folderIds = folderIdsOfTree(buildFolderTree(snapshot.groups));
			const freshIds = folderIds.filter((id) => !knownFolderIdsRef.current.has(id));
			if (freshIds.length > 0) {
				for (const id of freshIds) knownFolderIdsRef.current.add(id);
				setExpandedIds((previous) => {
					const next = new Set([...previous, ...freshIds]);
					saveExpanded(selectionKeys, next);
					return next;
				});
			}
			setTreeStatus(treeStatusOf(snapshot, true));
			setTreeNote(noteOf(snapshot));
			setTreeRefreshing(snapshot.refreshing);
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
				return mapsEqual(previous, next, syncEqual) ? previous : next;
			});
			if (snapshot.discoveryRevision !== revisionRef.current) {
				revisionRef.current = snapshot.discoveryRevision;
				const plan = planSelection(snapshot.nodes, snapshot.root, loadSelection(selectionKeys));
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
		preloadWorkspace(preloadScope, getWorkspaceSnapshot(preloadScope) === null ? {} : { force: true });
		const current = getWorkspaceSnapshot(preloadScope);
		if (current !== null) apply(current);
		return subscribeWorkspace(preloadScope, () => {
			const snapshot = getWorkspaceSnapshot(preloadScope);
			if (snapshot !== null) apply(snapshot);
		});
	}, [hasWorkspace, workspaceKey, preloadScope]);

	/** 重新扫描仓库树。 */
	const rescan = React.useCallback(() => {
		if (!hasWorkspace || workspaceKey === undefined) return;
		dropWorkspace(preloadScope);
		preloadWorkspace(preloadScope);
		setSyncById(new Map());
		revisionRef.current = -1;
		pendingSelectionRef.current = null;
		setScanSeq((previous) => previous + 1);
	}, [hasWorkspace, workspaceKey, preloadScope]);

	/** 按最新结构重取仓库树，不清空已显示的树。 */
	const refreshTree = React.useCallback((): void => { if (hasWorkspace) refreshWorkspace(preloadScope); }, [hasWorkspace, preloadScope]);

	/** 用户主动刷新仓库树。 */
	const rescanTree = React.useCallback((): void => { if (hasWorkspace) rescanWorkspace(preloadScope); }, [hasWorkspace, preloadScope]);

	/** 选中一个仓库节点并持久化。 */
	const selectNode = React.useCallback((node: RepoNode) => {
		pendingSelectionRef.current = null;
		setSelectedId((previous) => {
			if (node.id === previous) return previous;
			saveSelection(selectionKeys, node.id);
			return node.id;
		});
	}, [selectionKeys]);

	/** 展开或收起一个仓库节点。 */
	const toggleNode = React.useCallback((node: RepoNode) => { toggleExpanded(node.id); }, [toggleExpanded]);

	/** 展开或收起一个文件夹分组。 */
	const toggleFolder = React.useCallback((_folder: string, id: string) => { toggleExpanded(id); }, [toggleExpanded]);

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
		repoNodes, folderGroups, treeStatus, treeNote, selectedId, expandedIds, visibleRows, syncById, selectedNode,
		selectNode, toggleNode, toggleFolder, setSelectedId, setSyncById, rescan, refreshTree, rescanTree, treeRefreshing,
	};
}
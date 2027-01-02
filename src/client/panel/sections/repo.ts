/**
 * 存储库分区：标题栏 + 仓库树 + 下沿拖拽手柄。
 *
 * 只接收已算好的数据与回调，状态与数据加载由面板主体持有。
 */
import React from 'react';
import {
	IconChevronDownOutlineRegular, IconFolderCloseRegular, IconPaperPlaneOutlineRegular, IconPlusOutlineRegular, IconSettingsOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { RepoRow, treeGuides, type RepoRowCallbacks } from '../repo-tree/repo-row.ts';
import { buildFolderTree, flattenFolderTree, folderGroupId, type FolderTreeNode, type FolderTreeRow } from '../repo-tree/repo-tree.ts';
import { folderNameOf } from '../../shared/path-key.ts';
import type { BusyFlags, RepoNode, RepoSync } from '../../shared/types.ts';
import { SectionHead } from './section-head.ts';
import { iconButton } from './icon-button.ts';
import { refreshIconButton } from './refresh-button.ts';
import css from '../../css/sections.module.css';
import shared from '../../css/shared.module.css';
import { t } from '../../i18n.ts';

/** 存储库分区。 */
export interface RepoSectionProps extends RepoRowCallbacks {
	readonly open: boolean;
	readonly height: number;
	readonly busy: BusyFlags;
	readonly treeStatus: 'loading' | 'ready' | 'empty' | 'error';
	readonly treeNote: string | null;
	readonly visibleRows: ReadonlyArray<{ node: RepoNode; depth: number }>;
	/** 仓库树根节点；没有 folderGroups 时的回退渲染。 */
	readonly nodes: readonly RepoNode[];
	/** 按文件夹分组的顶层节点。 */
	readonly folderGroups?: readonly { readonly folder: string; readonly nodes: readonly RepoNode[]; readonly error: string | null }[];
	readonly selectedId: string | null;
	readonly expandedIds: ReadonlySet<string>;
	readonly syncById: ReadonlyMap<string, RepoSync>;
	readonly selectedSync: RepoSync | null;
	readonly loadedPath: string | null;
	readonly headHash: string | null;
	readonly refreshing: boolean;
	readonly onRescanTree: () => void;
	readonly onToggleSection: () => void;
	readonly onOpenSettings: () => void;
	readonly onOpenFeedback: () => void;
	readonly onClone: () => void;
	readonly cloneBusy: boolean;
	readonly onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
	/** 切换文件夹分组展开态。 */
	readonly onFolderToggle?: (folder: string, id: string) => void;
}

/** 文件夹分组行：文件夹图标、名称与展开箭头。 */
function FolderGroupRow({
	folder, depth, expanded, onToggle, tabIndex, onFocus,
}: {
	readonly folder: string;
	readonly depth: number;
	readonly expanded: boolean;
	readonly onToggle: () => void;
	readonly tabIndex: number;
	readonly onFocus: () => void;
}): React.ReactElement {
	const guides = treeGuides(depth);
	return React.createElement(
		'div',
		{
			className: css.folderRow,
			title: folder,
			role: 'treeitem',
			tabIndex,
			'aria-level': depth + 1,
			'aria-expanded': expanded,
			onFocus,
			onClick: onToggle,
		},
		...guides,
		React.createElement('span', {
			className: `${shared.repoChevron} ${expanded ? '' : shared.isCollapsed}`,
			'aria-hidden': 'true',
		}, React.createElement(IconChevronDownOutlineRegular, { size: 12 })),
		React.createElement(IconFolderCloseRegular, { size: 14, className: css.folderIcon }),
		React.createElement('span', { className: css.folderName }, folderNameOf(folder)),
	);
}

/** 统计一组节点（含子节点）的总数。 */
function countNodes(nodes: readonly RepoNode[]): number {
	let total = 0;
	for (const node of nodes) {
		total += 1 + countNodes(node.children);
	}
	return total;
}

/** 递归统计文件夹树下的仓库数。 */
function countFolderTree(tree: readonly FolderTreeNode[]): number {
	let total = 0;
	for (const folder of tree) {
		total += countNodes(folder.repos) + countFolderTree(folder.children);
	}
	return total;
}

type RepoVisibleRow = FolderTreeRow;

/** 存储库分区。 */
function RepoSectionView({
	open, height, busy, treeStatus, treeNote, visibleRows, nodes, folderGroups, selectedId, expandedIds, syncById, selectedSync, loadedPath, headHash,
	onToggleSection, onOpenSettings, onOpenFeedback, onClone, cloneBusy, refreshing, onRescanTree,
	onSelect, onToggle, onMoreActions, onBranchClick, onResizeStart, onFolderToggle,
}: RepoSectionProps): React.ReactElement {
	const treeRef = React.useRef<HTMLDivElement | null>(null);
	const [focusedId, setFocusedId] = React.useState<string | null>(null);
	const useFolders = folderGroups !== undefined;
	const folderTree = React.useMemo(() => (folderGroups === undefined ? [] : buildFolderTree(folderGroups)), [folderGroups]);
	const rows = React.useMemo((): RepoVisibleRow[] => {
		if (useFolders) return flattenFolderTree(folderTree, expandedIds);
		return visibleRows.map((row) => ({ kind: 'repo' as const, folder: null, node: row.node, depth: row.depth, key: row.node.id }));
	}, [useFolders, folderTree, expandedIds, visibleRows]);
	const selectedVisible = selectedId !== null && rows.some((row) => row.node !== null && row.node.id === selectedId);
	const focusedVisible = focusedId !== null && rows.some((row) => row.key === focusedId);
	const activeRowId = focusedVisible ? focusedId : (selectedVisible ? selectedId : rows[0]?.key ?? null);

	/** 把焦点移到树内指定序号的可见行。 */
	const focusRowAt = (index: number): void => {
		treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]')[index]?.focus();
	};

	/** 展开或收起一行：文件夹切换分组，仓库切换子节点。 */
	const toggleRow = (row: RepoVisibleRow): void => {
		if (row.node === null) {
			onFolderToggle?.(row.folder, folderGroupId(row.folder));
			return;
		}
		onToggle(row.node);
	};

	/** 树模式的方向键导航与单 Tab 停靠点配合。 */
	const onTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		const target = event.target as HTMLElement;
		const row = target.closest<HTMLElement>('[role="treeitem"]');
		if (row === null || row !== target) return;
		const elements = Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
		const index = elements.indexOf(row);
		if (index < 0 || index >= rows.length) return;
		const current = rows[index];
		let handled = true;
		const hasVisibleChild = (index + 1 < rows.length && rows[index + 1].depth > current.depth);
		const parentIndex = (): number => {
			for (let parent = index - 1; parent >= 0; parent -= 1) {
				if (rows[parent].depth < current.depth) return parent;
			}
			return -1;
		};
		const isExpanded = current.node === null ? expandedIds.has(current.key) : expandedIds.has(current.node.id);
		const canExpand = current.node === null || current.node.children.length > 0;
		switch (event.key) {
			case 'ArrowDown':
				if (index + 1 < elements.length) focusRowAt(index + 1);
				break;
			case 'ArrowUp':
				if (index > 0) focusRowAt(index - 1);
				break;
			case 'Home':
				focusRowAt(0);
				break;
			case 'End':
				focusRowAt(elements.length - 1);
				break;
			case 'ArrowRight': {
				if (!canExpand) { handled = false; break; }
				if (!isExpanded) { toggleRow(current); break; }
				if (hasVisibleChild) focusRowAt(index + 1);
				break;
			}
			case 'ArrowLeft': {
				if (canExpand && isExpanded) { toggleRow(current); break; }
				const parent = parentIndex();
				if (parent >= 0) focusRowAt(parent);
				break;
			}
			default:
				handled = false;
		}
		if (handled) event.preventDefault();
	};
	const totalRepos = useFolders ? countFolderTree(folderTree) : countNodes(nodes);
	const headActions = React.createElement(
		React.Fragment,
		null,
		refreshIconButton(t('重新扫描仓库树'), refreshing, false, onRescanTree),
		iconButton({ title: t('克隆远程仓库'), disabled: busy.network || cloneBusy, onClick: onClone, children: React.createElement(IconPlusOutlineRegular, { size: 14 }) }),
		iconButton({ title: t('反馈'), onClick: onOpenFeedback, children: React.createElement(IconPaperPlaneOutlineRegular, { size: 14 }) }),
		iconButton({ title: t('设置'), onClick: onOpenSettings, children: React.createElement(IconSettingsOutlineRegular, { size: 14 }) }),
	);
	return React.createElement(
		'div',
		{ className: css.sec },
		React.createElement(SectionHead, {
			title: t('存储库'),
			open,
			onToggle: onToggleSection,
			refreshing,
			before: treeNote !== null && React.createElement('span', { className: css.secNote, title: treeNote }, '⚠'),
			actions: headActions,
		}),
		React.createElement('div', {
			className: css.repos,
			role: 'tree',
			'aria-label': t('存储库'),
			ref: treeRef,
			onKeyDown: onTreeKeyDown,
			style: { maxHeight: height, overflowY: 'auto' },
		},
			treeStatus === 'loading' && React.createElement('div', { className: shared.hint }, t('正在发现仓库…')),
			treeStatus !== 'loading' && totalRepos === 0
				&& React.createElement('div', { className: shared.hint }, t('没有发现 git 仓库')),
			...rows.map((row) => {
				const tabIndex = row.key === activeRowId ? 0 : -1;
				const onFocus = (): void => { setFocusedId(row.key); };
				if (row.node === null) {
					return React.createElement(FolderGroupRow, {
						key: row.key, folder: row.folder, depth: row.depth,
						expanded: expandedIds.has(row.key),
						onToggle: () => { toggleRow(row); }, tabIndex, onFocus,
					});
				}
				const node = row.node;
				return React.createElement(RepoRow, {
					key: row.key, node, depth: row.depth,
					active: node.id === selectedId,
					expanded: expandedIds.has(node.id),
					sync: node.id === selectedId && selectedSync !== null ? selectedSync : syncById.get(node.id),
					onSelect, onToggle, onMoreActions, onBranchClick, loadedPath, headHash, tabIndex, onFocus,
				});
			}),
		),
		open && React.createElement('div', {
			className: shared.secResize,
			title: t('拖动调整存储库区高度'),
			onPointerDown: onResizeStart,
		}),
	);
}

export const RepoSection = React.memo(RepoSectionView);

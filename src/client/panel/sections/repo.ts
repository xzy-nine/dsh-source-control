/**
 * 存储库分区：标题栏 + 仓库树 + 下沿拖拽手柄。
 *
 * 只接收已算好的数据与回调，状态与数据加载由面板主体持有。
 */
import React from 'react';
import {
	IconPaperPlaneOutlineRegular, IconPlusOutlineRegular, IconSettingsOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { RepoRow, type RepoRowCallbacks } from '../repo-tree/repo-row.ts';
import type { BusyFlags, RepoNode, RepoSync } from '../../shared/types.ts';
import { SectionHead } from './section-head.ts';
import { iconButton } from './icon-button.ts';
import { refreshIconButton } from './refresh-button.ts';
import css from '../../css/sections.module.css';
import shared from '../../css/shared.module.css';
import { t } from '../../i18n.ts';
import { CollapseRegion } from '../../ui/motion.ts';

/** 存储库分区。 */
export interface RepoSectionProps extends RepoRowCallbacks {
	readonly open: boolean;
	readonly height: number;
	readonly busy: BusyFlags;
	readonly treeStatus: 'loading' | 'ready' | 'empty' | 'error';
	readonly treeNote: string | null;
	readonly visibleRows: ReadonlyArray<{ node: RepoNode; depth: number }>;
	/** 仓库树根节点；渲染时按展开集合递归，子级容器负责过渡。 */
	readonly nodes: readonly RepoNode[];
	readonly selectedId: string | null;
	readonly expandedIds: ReadonlySet<string>;
	readonly syncById: ReadonlyMap<string, RepoSync>;
	/**
	 * 选中仓库的同步状态；取自当前工作区快照。
	 *
	 * 比仓库树的批量取数新（那一份只在预加载与作废后重取），选中行用它才能与图形区一致。
	 */
	readonly selectedSync: RepoSync | null;
	/** 已加载仓库的路径：与选中行一致时该行才用 `headHash`。 */
	readonly loadedPath: string | null;
	readonly headHash: string | null;
	/** 仓库树是否正在后台重取；标题栏据此给出进行中指示。 */
	readonly refreshing: boolean;
	/** 按磁盘现状重扫整棵仓库树。 */
	readonly onRescanTree: () => void;
	readonly onToggleSection: () => void;
	readonly onOpenSettings: () => void;
	/** 打开设置并直接落在反馈页签。 */
	readonly onOpenFeedback: () => void;
	/** 克隆远程仓库：输入地址后选父目录，在其中创建同名子目录。 */
	readonly onClone: () => void;
	/** 克隆进行中：只禁用克隆入口，不影响其它控件。 */
	readonly cloneBusy: boolean;
	readonly onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
}

/**
 * 存储库分区：标题栏 + 仓库树 + 下沿拖拽手柄。
 *
 * @param props - 见 {@link RepoSectionProps}。
 * @returns 分区元素。
 */
function RepoSectionView({
	open, height, busy, treeStatus, treeNote, visibleRows, nodes, selectedId, expandedIds, syncById, selectedSync, loadedPath, headHash,
	onToggleSection, onOpenSettings, onOpenFeedback, onClone, cloneBusy, refreshing, onRescanTree,
	onSelect, onToggle, onMoreActions, onBranchClick, onResizeStart,
}: RepoSectionProps): React.ReactElement {
	const treeRef = React.useRef<HTMLDivElement | null>(null);
	const [focusedId, setFocusedId] = React.useState<string | null>(null);
	const selectedVisible = selectedId !== null && visibleRows.some(({ node }) => node.id === selectedId);
	const focusedVisible = focusedId !== null && visibleRows.some(({ node }) => node.id === focusedId);
	const activeRowId = focusedVisible ? focusedId : (selectedVisible ? selectedId : visibleRows[0]?.node.id ?? null);
	/** 把焦点移到树内指定序号的可见行。 */
	const focusRowAt = (index: number): void => {
		const rows = treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]');
		rows?.[index]?.focus();
	};
	/** 树模式的方向键导航与单 Tab 停靠点配合。 */
	const onTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		const target = event.target as HTMLElement;
		const row = target.closest<HTMLElement>('[role="treeitem"]');
		if (row === null || row !== target) return;
		const rows = Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
		const index = rows.indexOf(row);
		if (index < 0 || index >= visibleRows.length) return;
		const { node, depth } = visibleRows[index];
		let handled = true;
		switch (event.key) {
			case 'ArrowDown':
				if (index + 1 < rows.length) focusRowAt(index + 1);
				break;
			case 'ArrowUp':
				if (index > 0) focusRowAt(index - 1);
				break;
			case 'Home':
				focusRowAt(0);
				break;
			case 'End':
				focusRowAt(rows.length - 1);
				break;
			case 'ArrowRight': {
				if (node.children.length === 0) { handled = false; break; }
				if (!expandedIds.has(node.id)) { onToggle(node); break; }
				if (index + 1 < visibleRows.length && visibleRows[index + 1].depth > depth) focusRowAt(index + 1);
				break;
			}
			case 'ArrowLeft': {
				if (expandedIds.has(node.id) && node.children.length > 0) { onToggle(node); break; }
				for (let parent = index - 1; parent >= 0; parent -= 1) {
					if (visibleRows[parent].depth < depth) { focusRowAt(parent); break; }
				}
				break;
			}
			default:
				handled = false;
		}
		if (handled) event.preventDefault();
	};
	/**
	 * 标题栏动作区。
	 *
	 * 刷新按磁盘现状重扫整棵树：仓库树只在结构事件与面板挂载时重取，事件漏掉或结构变化无法
	 * 只靠事件补齐时（`.gitmodules` 被改、仓库被移动或改过名）需要用户主动要一次。
	 *
	 * 克隆在设置左侧：两个入口都作用于整个存储库区，克隆期间只禁用克隆自身。反馈与设置是
	 * 本地入口，不随仓库操作禁用。
	 */
	/** 递归渲染仓库节点；每个有子节点的仓库把子级包在高度过渡中。 */
	const renderTree = (list: readonly RepoNode[], depth: number): React.ReactElement[] => list.map((node) => {
		const hasChildren = node.children.length > 0;
		const expanded = expandedIds.has(node.id);
		return React.createElement('div', { key: node.id, className: css.repoBranchGroup, role: 'none' },
			React.createElement(RepoRow, {
				node, depth,
				active: node.id === selectedId,
				expanded,
				// 选中行用快照值；仓库树的批量取数较旧，两者混用会让同一行在两个数之间跳。
				sync: node.id === selectedId && selectedSync !== null ? selectedSync : syncById.get(node.id),
				onSelect, onToggle, onMoreActions, onBranchClick, loadedPath, headHash,
				tabIndex: node.id === activeRowId ? 0 : -1,
				onFocus: () => { setFocusedId(node.id); },
			}),
			hasChildren && React.createElement(CollapseRegion, { open: expanded, className: css.repoChildren }, renderTree(node.children, depth + 1)),
		);
	});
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
		React.createElement(CollapseRegion, {
			open, scroll: true, className: css.repos, role: 'tree', label: t('存储库'), nodeRef: treeRef, onKeyDown: onTreeKeyDown,
			style: { maxHeight: height, overflowY: 'auto' },
		},
			treeStatus === 'loading' && React.createElement('div', { className: shared.hint }, t('正在发现仓库…')),
			treeStatus !== 'loading' && visibleRows.length === 0
				&& React.createElement('div', { className: shared.hint }, t('没有发现 git 仓库')),
			...renderTree(nodes, 0),
		),
		open && React.createElement('div', {
			className: shared.secResize,
			title: t('拖动调整存储库区高度'),
			onPointerDown: onResizeStart,
		}),
	);
}

export const RepoSection = React.memo(RepoSectionView);

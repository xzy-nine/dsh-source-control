/**
 * 存储库树的一行：仓库、工作树或子模块。
 */
import React from 'react';
import {
	IconArchiveOutlineRegular, IconChevronDownOutlineRegular,
	IconEllipsisOutlineRegular, IconEnhanceOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { RepoIcon } from '../../ui/ref-icons.ts';
import { GitGraphIcon } from '../../ui/plugin-icon.ts';
import type { RepoNode, RepoSync } from '../../shared/types.ts';
import css from '../../css/repo-row.module.css';
import shared from '../../css/shared.module.css';
import { cx } from '../../css/cx.ts';
import { t } from '../../i18n.ts';
import { rowEventAt, rowKeyHandler } from '../../ui/row-keys.ts';

/**
 * 存储库树里一行的交互回调。
 *
 * 分区把这一组原样交给每一行，行本身只决定画法与命中区域。
 */
export interface RepoRowCallbacks {
	readonly onSelect: (node: RepoNode) => void;
	readonly onToggle: (node: RepoNode) => void;
	readonly onMoreActions?: ((node: RepoNode, event: React.MouseEvent<HTMLElement>) => void) | undefined;
	readonly onBranchClick?: ((node: RepoNode, event: React.MouseEvent<HTMLElement>) => void) | undefined;
}

/** 存储库树一行的属性。 */
export interface RepoRowProps extends RepoRowCallbacks {
	readonly node: RepoNode;
	readonly depth: number;
	readonly active: boolean;
	readonly expanded: boolean;
	readonly sync?: RepoSync | undefined;
	/**
	 * 已加载仓库的 HEAD 提交哈希：该仓库的分离头指针显示它，其余行不显示。
	 *
	 * 它属于「已加载的那个仓库」，不是本行的。套到别的行上会让子模块或别的工作树显示另一个
	 * 仓库的检出提交。
	 */
	readonly loadedPath: string | null;
	readonly headHash: string | null;
	/** 树内焦点落点的 tabIndex：0 为唯一 Tab 停靠点，-1 可编程聚焦。 */
	readonly tabIndex: number;
	/** 行获得焦点时通知树管理焦点位置。 */
	readonly onFocus?: (() => void) | undefined;
}

/** 按层级生成缩进参考线。 */
export function treeGuides(depth: number): React.ReactElement[] {
	const guides: React.ReactElement[] = [];
	for (let i = 0; i < depth; i++) guides.push(React.createElement('span', { key: i, className: shared.repoGuide }));
	return guides;
}

/**
 * 存储库树的一行。
 *
 * @param props - 见 {@link RepoRowProps}。
 * @returns 行元素。
 */
function RepoRowView({ node, depth, active, expanded, sync, onSelect, onToggle, onMoreActions, onBranchClick, loadedPath, headHash, tabIndex, onFocus }: RepoRowProps): React.ReactElement {
	const hasChildren = node.children.length > 0;
	const isWorktree = node.kind === 'worktree';
	const isSubmodule = node.kind === 'submodule';
	const guides = treeGuides(depth);
	const branchName = (sync?.branch ?? node.branch) ?? '';
	// 分离头指针的短哈希取本行来源：已加载的仓库用刚读到的 HEAD，其余行用节点自己的。
	const detachedHash = node.path === loadedPath ? headHash : node.head;
	const isDetached = branchName === '' && detachedHash !== null;
	const refText = isDetached ? detachedHash.slice(0, 7) : branchName;
	return React.createElement(
		'div',
		{
			className: cx(css.repo, active && css.isActive, !node.available && css.isMissing),
			title: node.path,
			role: 'treeitem',
			tabIndex,
			'aria-level': depth + 1,
			'aria-selected': active,
			'aria-expanded': hasChildren ? expanded : undefined,
			onFocus,
			onClick: () => { onSelect(node); },
			onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => { event.preventDefault(); onMoreActions?.(node, event); },
			onKeyDown: rowKeyHandler<HTMLDivElement>({
				onActivate: () => { onSelect(node); },
				onContextMenu: onMoreActions === undefined ? undefined : (menuEvent) => { onMoreActions(node, menuEvent); },
			}),
		},
		...guides,
		React.createElement('span', {
			className: cx(shared.repoChevron, !expanded && shared.isCollapsed, !hasChildren && shared.isEmpty),
			'aria-hidden': 'true',
			onClick: (event: React.MouseEvent<HTMLSpanElement>) => { event.stopPropagation(); if (hasChildren) onToggle(node); },
		}, React.createElement(IconChevronDownOutlineRegular, { size: 12 })),
		isWorktree
			? React.createElement(IconEnhanceOutlineRegular, { size: 14, className: css.repoIcon })
			: isSubmodule
				? React.createElement(IconArchiveOutlineRegular, { size: 14, className: css.repoIcon })
				: React.createElement(RepoIcon),
		React.createElement('span', { className: css.repoName }, node.name),
		refText !== '' && React.createElement(GitGraphIcon, { size: 12, className: css.repoBranchIcon }),
		refText !== '' && React.createElement('span', {
			className: cx(css.repoBranch, onBranchClick !== undefined && !isDetached && css.isClickable),
			onClick: (event: React.MouseEvent<HTMLSpanElement>) => { if (onBranchClick !== undefined && !isDetached) { event.stopPropagation(); onBranchClick(node, event); } },
			...(onBranchClick !== undefined && !isDetached
				? {
					role: 'button',
					tabIndex: -1,
					onKeyDown: (event: React.KeyboardEvent<HTMLSpanElement>) => {
						if (event.key !== 'Enter' && event.key !== ' ') return;
						event.preventDefault();
						event.stopPropagation();
						onBranchClick(node, rowEventAt(event.currentTarget));
					},
				}
				: {}),
		}, refText),
		node.shallowClone && React.createElement('span', {
			className: css.repoShallow, title: t("浅克隆：历史被截断，右键可恢复完整历史"),
		}, t("浅")),
		sync !== undefined && (sync.ahead > 0 || sync.behind > 0) && React.createElement(
			'span',
			{ className: css.repoSync, title: t(`领先 {__p0__}、落后 {__p1__}`, { __p0__: sync.ahead, __p1__: sync.behind }) },
			sync.behind > 0 && React.createElement('span', null, `↓${sync.behind}`),
			sync.ahead > 0 && React.createElement('span', null, `↑${sync.ahead}`),
		),
		React.createElement('button', {
			type: 'button', className: css.repoMore, title: t("更多操作"), 'aria-label': t("更多操作"), tabIndex: -1,
			onClick: (event: React.MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); onMoreActions?.(node, event); },
		}, React.createElement(IconEllipsisOutlineRegular, { size: 14 })),
	);
}

export const RepoRow = React.memo(RepoRowView);

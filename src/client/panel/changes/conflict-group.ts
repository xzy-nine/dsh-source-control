/**
 * 变更区的「合并冲突」分组：未合并条目的行、行内解决动作与右键菜单。
 *
 * 冲突条目没有 stage 0，暂存与丢弃对它们无效（`git restore` 会以 `is unmerged` 失败），
 * 因此这一组的行内动作换成解决动作。分组常驻在暂存/未暂存两组之前，与 VS Code 的
 * 「Merge Changes」同一位置；没有冲突时不渲染。
 */
import React from 'react';
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { changeRowsOf, nestedRowsOf, type NestedChangeRow } from './change-tree.ts';
import type { ChangeTreeGroupFields } from './change-tree-group.ts';
import { addToChatButton, ChangeGroupShell, changeTreeNodes, openFileChangeMenu } from './changes.ts';
import { conflictActionsOf, conflictCodeOf, conflictKindOf } from '../conflicts.ts';
import { CONFLICT_KIND_TEXT } from '../../../shared/conflict-kind.ts';
import type { ChangeMenuDeps } from './change-menu.ts';
import type { ChangeActions, ConflictAction, ConflictStages, WorkingTreeEntry } from '../../shared/types.ts';
import css from '../../css/changes.module.css';
import { cx } from '../../css/cx.ts';
import { stopThen } from '../../ui/stop-then.ts';
import { t } from '../../i18n.ts';

/** 合并冲突分组的属性。 */
export interface ConflictGroupProps extends ChangeActions, ChangeTreeGroupFields {
	readonly entries: readonly WorkingTreeEntry[];
	readonly busy: boolean;
	readonly open: boolean;
	readonly onToggleGroup: () => void;
	/** 各冲突路径的阶段；未查到或已解决的路径缺省。 */
	readonly stagesByPath: ReadonlyMap<string, ConflictStages>;
	/** 打开冲突文件的差异页。 */
	readonly onOpen: (entry: WorkingTreeEntry) => void;
	/** 执行一个解决动作；失败原因由面板统一报出。 */
	readonly onResolve: (paths: readonly string[], action: ConflictAction) => void;
	/** 菜单依赖面；冲突行的菜单同样走 change-menu 注册表。 */
	readonly menu: ChangeMenuDeps;
	/** 把该目标写成 `@` 引用插进对话输入框。 */
	readonly onAddToChat: (path: string, folder: boolean) => void;
}

/**
 * 生成某个冲突行在其种类下可用的动作按钮。
 *
 * @param entry - 冲突条目。
 * @param stages - 该条目的阶段。
 * @param busy - 是否正在执行仓库操作。
 * @param onResolve - 执行动作。
 * @returns 按钮元素。
 */
function conflictButtons(
	entry: WorkingTreeEntry,
	stages: ConflictStages | null,
	busy: boolean,
	onResolve: (paths: readonly string[], action: ConflictAction) => void,
): React.ReactNode[] {
	const usable = conflictActionsOf(entry, stages).filter((item) => item.enabled && item.action !== 'restoreMarkers');
	const nodes: React.ReactNode[] = [];
	for (const item of usable) {
		nodes.push(React.createElement('button', {
			key: item.action, type: 'button', className: css.changeBtn, title: item.title,
			disabled: busy,
			onClick: stopThen(() => { onResolve([entry.path], item.action); }),
		}, item.action === 'markResolved'
			? React.createElement(IconCheckOutlineRegular, { size: 14 })
			: React.createElement('span', { className: css.conflictActionText }, item.action === 'ours' ? t("我") : item.action === 'theirs' ? t("他") : t("删"))));
	}
	return nodes;
}

/**
 * 合并冲突分组。
 *
 * @param props - 见 {@link ConflictGroupProps}。
 * @returns 分组元素；没有未合并条目时返回空数组。
 */
function ConflictGroupView({
	entries, busy, collapsed, toggleChange, groupKey, open, onToggleGroup, stagesByPath, onOpen, onResolve, menu, onAddToChat,
}: ConflictGroupProps): React.ReactElement | [] {
	const conflicts = React.useMemo(() => entries.filter((entry) => conflictKindOf(entry) !== null), [entries]);
	const rows = React.useMemo<NestedChangeRow[]>(() => nestedRowsOf(changeRowsOf(conflicts, new Set())), [conflicts]);
	if (conflicts.length === 0) return [];
	const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>, entry: WorkingTreeEntry): void => {
		openFileChangeMenu(event, menu, entry);
	};
	return React.createElement(ChangeGroupShell, {
		title: t("合并冲突"),
		count: String(conflicts.length),
		open,
		onToggleGroup,
	},
		...conflictNodes(rows, busy, (path) => { toggleChange(groupKey, path); }, onOpen, handleContextMenu, stagesByPath, onResolve,
			(path, folder) => { onAddToChat(path, folder); }, collapsed),
	);
}

/**
 * 冲突分组的全部行：文件夹行带子树，冲突文件行带解决按钮。
 *
 * @param rows - 该分组的嵌套行。
 * @param busy - 仓库操作进行中时按钮禁用。
 * @param onToggle - 切换某目录折叠状态。
 * @param onOpen - 打开冲突文件。
 * @param onContextMenu - 文件行的右键菜单。
 * @param stagesByPath - 各冲突路径的阶段。
 * @param onResolve - 执行解决动作。
 * @param onAddToChat - 插入该目标的对话引用。
 * @returns 行元素序列。
 */
function conflictNodes(
	rows: readonly NestedChangeRow[],
	busy: boolean,
	onToggle: (path: string) => void,
	onOpen: (entry: WorkingTreeEntry) => void,
	onContextMenu: (event: React.MouseEvent<HTMLDivElement>, entry: WorkingTreeEntry) => void,
	stagesByPath: ReadonlyMap<string, ConflictStages>,
	onResolve: (paths: readonly string[], action: ConflictAction) => void,
	onAddToChat: (path: string, folder: boolean) => void,
	collapsed?: ReadonlySet<string>,
): React.ReactElement[] {
	return changeTreeNodes(
		rows,
		(node) => {
			const entry = node.row.entry;
			const kind = conflictKindOf(entry);
			const code = conflictCodeOf(entry);
			return {
				title: kind === null ? entry.path : `${entry.path}（${CONFLICT_KIND_TEXT[kind]}）`,
				onClick: () => { if (!busy) onOpen(entry); },
				onContextMenu: (event) => { onContextMenu(event, entry); },
				children: [
					addToChatButton(busy, () => { onAddToChat(entry.path, false); }),
					...conflictButtons(entry, stagesByPath.get(entry.path) ?? null, busy, onResolve),
					React.createElement('span', { key: 'status', className: cx(css.rowTail, css.status, css.conflictStatus), 'data-type': code }, code),
				],
			};
		},
		(node) => ({ onToggle, actions: addToChatButton(busy, () => { onAddToChat(node.row.path, true); }) }),
		{ collapsed },
	);
}

export const ConflictGroup = React.memo(ConflictGroupView);

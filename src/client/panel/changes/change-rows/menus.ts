/**
 * 变更区右键菜单的弹出入口：目标菜单、文件行与文件夹行。
 */
import type React from 'react';
import { showContextMenu, type ContextMenuItem } from '../../../ui/context-menu.ts';
import { MENU_TARGET_CLASS } from '../../../css/state-classes.ts';
import { changeMenuItems, type ChangeMenuContext, type ChangeMenuDeps } from '../change-menu.ts';
import type { ChangeRow } from '../change-tree.ts';
import type { WorkingTreeEntry } from '../../../shared/types.ts';

export function openTargetMenu(event: React.MouseEvent<HTMLElement>, build: () => ContextMenuItem[]): void {
	event.preventDefault();
	const target = event.currentTarget;
	target.classList.add(MENU_TARGET_CLASS);
	showContextMenu({
		x: event.clientX, y: event.clientY, items: build(),
		onClose: () => { target.classList.remove(MENU_TARGET_CLASS); },
	});
}

/**
 * 在指针位置弹出某个变更目标的右键菜单。
 *
 * 目标行上的右键一律先阻止冒泡：不回传的话，事件会落到外层分组或面板，两次弹菜单。
 *
 * @param event - 右键事件。
 * @param spec - 该目标的菜单上下文。
 * @returns 无。
 */
export function openChangeTargetMenu(event: React.MouseEvent<HTMLElement>, spec: ChangeMenuContext): void {
	event.stopPropagation();
	openTargetMenu(event, () => changeMenuItems(spec));
}

/**
 * 弹出一个文件行的右键菜单；未跟踪与否决定「丢弃」走哪条命令。
 *
 * @param event - 右键事件。
 * @param deps - 变更区的数据与回调。
 * @param entry - 文件行条目。
 * @returns 无。
 */
export function openFileChangeMenu(
	event: React.MouseEvent<HTMLElement>,
	deps: ChangeMenuDeps,
	entry: WorkingTreeEntry,
): void {
	openChangeTargetMenu(event, {
		target: 'file', deps, path: entry.path, paths: [entry.path], count: 1,
		entry, untracked: entry.index === '?' && entry.worktree === '?',
	});
}

/**
 * 弹出一个文件夹行的右键菜单；文件夹按目录整体执行，因此 pathspec 带尾斜杠。
 *
 * @param event - 右键事件。
 * @param deps - 变更区的数据与回调。
 * @param row - 文件夹行。
 * @returns 无。
 */
export function openFolderChangeMenu(
	event: React.MouseEvent<HTMLElement>,
	deps: ChangeMenuDeps,
	row: Extract<ChangeRow, { kind: 'folder' }>,
): void {
	openChangeTargetMenu(event, {
		target: 'folder', deps, path: row.path, paths: [row.path + '/'], count: row.count,
		entry: null, untracked: false,
	});
}

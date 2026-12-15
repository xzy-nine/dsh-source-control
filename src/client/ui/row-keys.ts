/**
 * 可点击行的键盘交互：Enter/Space 激活，菜单键或 Shift+F10 打开上下文菜单，
 * 可展开行用左右方向键切换展开状态。
 */
import type React from 'react';

/** 行键盘交互的回调面。 */
export interface RowKeyOptions<E extends HTMLElement = HTMLElement> {
	/** Enter 或 Space 时执行的动作。 */
	readonly onActivate: (event: React.KeyboardEvent<E>) => void;
	/** 菜单键或 Shift+F10 时调用；坐标取自行的包围盒。 */
	readonly onContextMenu?: ((event: React.MouseEvent<E>) => void) | undefined;
	/** 行的展开状态；省略时不处理左右方向键。 */
	readonly expanded?: boolean | undefined;
	/** 左右方向键切换展开状态的动作。 */
	readonly onToggle?: (() => void) | undefined;
}

/**
 * 在行内的子控件上按键时不触发行的激活或菜单。
 *
 * @param event - 键盘事件。
 * @returns 事件来自行内可交互子元素时为 true。
 */
export function fromInteractiveChild(event: React.KeyboardEvent<HTMLElement>): boolean {
	const target = event.target as HTMLElement | null;
	if (target === null || target === event.currentTarget) return false;
	return target.closest('button, a, input, textarea, select, [role="button"], [contenteditable="true"]') !== null;
}

/**
 * 为键盘触发构造与鼠标事件同形的坐标事件。
 *
 * @param target - 行元素。
 * @returns 带视口坐标的事件对象。
 */
export function rowEventAt<E extends HTMLElement>(target: E): React.MouseEvent<E> {
	const rect = target.getBoundingClientRect();
	const clientX = Math.round(rect.left + Math.min(24, Math.max(0, rect.width / 2)));
	const clientY = Math.round(rect.top + Math.min(12, Math.max(0, rect.height / 2)));
	return {
		currentTarget: target,
		target,
		clientX,
		clientY,
		preventDefault() { /* 键盘触发的默认行为已在调用方阻止 */ },
		stopPropagation() { /* 合成事件不参与冒泡 */ },
	} as unknown as React.MouseEvent<E>;
}

/**
 * 处理行上的键盘事件。
 *
 * @param event - 键盘事件。
 * @param options - 见 {@link RowKeyOptions}。
 * @returns 无。
 */
export function handleRowKeyDown<E extends HTMLElement>(event: React.KeyboardEvent<E>, options: RowKeyOptions<E>): void {
	if (fromInteractiveChild(event)) return;
	if (event.key === 'Enter' || event.key === ' ') {
		event.preventDefault();
		options.onActivate(event);
		return;
	}
	const arrowTarget = event.key === 'ArrowRight' ? false : (event.key === 'ArrowLeft' ? true : null);
	if (arrowTarget !== null && options.expanded === arrowTarget && options.onToggle !== undefined) {
		event.preventDefault();
		options.onToggle();
		return;
	}
	if (options.onContextMenu !== undefined && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
		event.preventDefault();
		options.onContextMenu(rowEventAt(event.currentTarget));
	}
}

/**
 * 生成绑定好回调的键盘事件处理器。
 *
 * @param options - 见 {@link RowKeyOptions}。
 * @returns 可直接传给行元素 `onKeyDown` 的函数。
 */
export function rowKeyHandler<E extends HTMLElement>(options: RowKeyOptions<E>): (event: React.KeyboardEvent<E>) => void {
	return (event) => { handleRowKeyDown(event, options); };
}

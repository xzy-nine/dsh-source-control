/**
 * 自建模态对话框的焦点管理：进入时聚焦对话框，Tab 在内部循环，Escape 关闭，
 * 关闭时把焦点还给打开前的元素。
 */
import React from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const MENU_POPUP = '[data-menu-popup], [role="menu"]';

/**
 * 取对话框内当前可聚焦的元素，排除隐藏项。
 *
 * @param root - 对话框元素。
 * @returns 按文档顺序排列的可聚焦元素。
 */
function focusableIn(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
		.filter((element) => element.getAttribute('aria-hidden') !== 'true' && !element.hasAttribute('inert'));
}

/**
 * 安装自建模态对话框的焦点管理。
 *
 * @param active - 对话框是否处于打开状态。
 * @param onClose - Escape 时的关闭回调。
 * @returns 挂在对话框根元素上的 ref；根元素需要 tabIndex=-1。
 */
export function useModalFocus<E extends HTMLElement>(active: boolean, onClose: () => void): React.RefObject<E | null> {
	const ref = React.useRef<E | null>(null);
	const closeRef = React.useRef(onClose);
	closeRef.current = onClose;
	React.useEffect(() => {
		if (!active) return undefined;
		const root = ref.current;
		if (root === null) return undefined;
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		root.focus({ preventScroll: true });
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
			const current = document.activeElement;
			if (current instanceof HTMLElement && current !== document.body && !root.contains(current)) {
				/* 焦点在更上层的对话框里时，由上层处理按键。 */
				return;
			}
			/* 本地菜单在捕获阶段先处理 Escape，并拥有自身打开期间的 Tab 与方向键。 */
			if (current instanceof Element && current.closest(MENU_POPUP) !== null) return;
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				closeRef.current();
				return;
			}
			if (event.key !== 'Tab') return;
			const items = focusableIn(root);
			if (items.length === 0) {
				event.preventDefault();
				root.focus({ preventScroll: true });
				return;
			}
			const first = items[0];
			const last = items[items.length - 1];
			const inside = current instanceof Node && root.contains(current);
			if (event.shiftKey) {
				if (!inside || current === root || current === first) {
					event.preventDefault();
					last.focus({ preventScroll: true });
				}
			} else if (!inside || current === root || current === last) {
				event.preventDefault();
				first.focus({ preventScroll: true });
			}
		};
		document.addEventListener('keydown', onKeyDown);
		return () => {
			document.removeEventListener('keydown', onKeyDown);
			if (previous !== null && previous.isConnected) previous.focus({ preventScroll: true });
		};
	}, [active]);
	return ref;
}

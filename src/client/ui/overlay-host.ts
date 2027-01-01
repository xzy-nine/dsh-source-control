/**
 * 覆盖层宿主：把弹窗与轻量提示渲染到根级 list 席位 `shell.overlay`。
 *
 * 弹窗按入队顺序全部渲染，各自的 Promise 只由自己摘除；提示保持单条，新的一条替换旧的。
 * 内容由它自己的完成回调经 {@link removeDialog}、{@link removeToast} 摘除。宿主由
 * {@link installOverlay} 注册并常驻挂载。
 */
import React from 'react';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';

/** 覆盖层中的一个条目：队列编号与要渲染的元素。 */
interface OverlayEntry {
	readonly id: number;
	readonly element: React.ReactElement;
}

/** 覆盖层的当前内容：弹窗按入队顺序排列，提示只有当前一条。 */
interface OverlayState {
	readonly dialogs: readonly OverlayEntry[];
	readonly toast: OverlayEntry | null;
}

/** 当前内容；无订阅者时也照常更新，宿主首帧据此读到已入队的内容。 */
const store = createSnapshotStore<OverlayState>({ dialogs: [], toast: null });

/** 队列编号；每次入队递增，供内容摘除自己。 */
let nextId = 1;

/**
 * 登记一项要渲染的覆盖层：分配一个队列编号，把元素放进指定槽位。
 *
 * 弹窗与提示的差别只在放进哪个槽位，编号分配与发布一致。
 *
 * @param render - 用队列编号构造元素；编号供摘除时使用。
 * @param place - 拿到编号与元素后给出新状态。
 * @returns 无。
 */
function pushOverlay(
	render: (id: number) => React.ReactElement,
	place: (state: OverlayState, id: number, element: React.ReactElement) => OverlayState,
): void {
	const id = nextId++;
	store.set(place(store.getSnapshot(), id, render(id)));
}
/**
 * 把一个弹窗排到队尾；先入队的先渲染。
 *
 * @param render - 用队列编号构造弹窗元素；编号供 {@link removeDialog} 摘除。
 * @returns 无。
 */
export function pushDialog(render: (id: number) => React.ReactElement): void {
	pushOverlay(render, (current, id, element) => ({ ...current, dialogs: [...current.dialogs, { id, element }] }));
}

/**
 * 按编号摘除弹窗；编号不在队列里时不动。
 *
 * @param id - 入队时给出的编号。
 * @returns 无。
 */
export function removeDialog(id: number): void {
	const current = store.getSnapshot();
	const dialogs = current.dialogs.filter((entry) => entry.id !== id);
	if (dialogs.length === current.dialogs.length) return;
	store.set({ ...current, dialogs });
}

/**
 * 放入一条提示；替换当前提示。
 *
 * @param render - 用队列编号构造提示元素；编号供 {@link removeToast} 摘除。
 * @returns 无。
 */
export function pushToast(render: (id: number) => React.ReactElement): void {
	pushOverlay(render, (current, id, element) => ({ ...current, toast: { id, element } }));
}

/**
 * 摘除提示；编号不是当前提示时不动。
 *
 * @param id - 入队时给出的编号。
 * @returns 无。
 */
export function removeToast(id: number): void {
	const current = store.getSnapshot();
	if (current.toast === null || current.toast.id !== id) return;
	store.set({ ...current, toast: null });
}

/**
 * 覆盖层宿主：常驻按入队顺序渲染全部弹窗与当前提示。
 *
 * 元素按队列编号换 key：同一文本再次提示、连续两次同类型弹窗都重新挂载，动画从头播放。
 *
 * @returns 覆盖层元素。
 */
export function OverlayHost(): React.ReactElement {
	const current = React.useSyncExternalStore((listener) => store.subscribe(listener), () => store.getSnapshot());
	const toast = current.toast;
	return React.createElement(
		React.Fragment,
		null,
		current.dialogs.map((entry) => React.cloneElement(entry.element, { key: `dialog-${String(entry.id)}` })),
		toast !== null && React.cloneElement(toast.element, { key: `toast-${String(toast.id)}` }),
	);
}

/** 席位服务中覆盖层注册用到的最小面。 */
export interface OverlaySlots {
	/** 把注册回调挂到席位；返回撤销函数。 */
	inject(name: string, register: () => unknown): () => void;
	/** 把一个组件注册进席位。 */
	register(meta: { readonly name: string; readonly id: string; readonly order: number }, component: () => React.ReactElement): unknown;
}

/**
 * 把覆盖层宿主注册进根级 list 席位。
 *
 * @param slots - 席位服务。
 * @returns 撤销注册的函数。
 */
export function installOverlay(slots: OverlaySlots): () => void {
	store.set({ dialogs: [], toast: null });
	const dispose = slots.inject('shell.overlay', () => slots.register(
		{ name: 'shell.overlay', id: 'dsh-source-control.overlay', order: 100 },
		OverlayHost,
	));
	return () => {
		if (typeof dispose === 'function') dispose();
		store.set({ dialogs: [], toast: null });
	};
}

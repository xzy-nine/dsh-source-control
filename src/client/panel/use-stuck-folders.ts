/**
 * 吸顶状态：给正钉在滚动容器顶部的文件夹行打上 {@link STUCK_FOLDER_CLASS}。
 *
 * `position:sticky` 不暴露「是否已吸住」，而 getBoundingClientRect 给出的是吸住之后的
 * **可见位置**。因此判据是「行已到达吸顶线，且它那棵子树还没结束」：
 *
 * - 行还在吸顶线下方：还没轮到它，跳过。
 * - 子树下沿已越过吸顶线：它已被推走，交给下一级或下一个同级目录。
 *
 * 贴线的行里取层级最深的一个，它盖住了较浅的几行。这个判据不要求精确贴线，
 * 滚到列表末尾、最后一行被内容底边抵住时仍然成立。
 *
 * 吸顶与否只在滚动时变化，而滚动期间重渲染代价高，因此直接切 DOM 类、不写 React 状态。
 */
import React from 'react';
import { STUCK_FOLDER_CLASS } from '../css/state-classes.ts';

/** 变更列表的行高，与 `--sc-row-h` 一致：吸顶线压在分组标题下方一行。 */
export const ROW_HEIGHT = 22;

/** 行已到吸顶线以上的容差（像素）：亚像素抖动不该改变结果。 */
const TOLERANCE = 1;

/**
 * 重算一次并把类打在当前吸住的那一行上。
 *
 * @param container - 滚动容器。
 * @param offset - 吸顶线距容器上沿的距离。
 */
function markStuck(container: HTMLElement, offset: number): void {
	const line = container.getBoundingClientRect().top + offset;
	/** 已到吸顶线、且子树尚未结束的行里，层级最深的那一个。 */
	let stuck: HTMLElement | null = null;
	let deepest = -1;
	const rows = container.querySelectorAll<HTMLElement>('[data-change-folder-row]');
	for (const row of rows) {
		// 提前一行判定：行滚到吸顶线前就换成吸顶文案，避免切换发生在贴线那一刻而出现高度差。
		if (row.getBoundingClientRect().top > line + ROW_HEIGHT + TOLERANCE) continue;
		// 行是子树容器的第一个孩子：子树下沿越过吸顶线，这一行的粘住范围就用完了。
		const subtree = row.parentElement;
		if (subtree !== null && subtree.getBoundingClientRect().bottom <= line + TOLERANCE) continue;
		const depth = Number(row.dataset.changeFolderDepth ?? '-1');
		if (!Number.isFinite(depth) || depth < deepest) continue;
		stuck = row;
		deepest = depth;
	}
	for (const row of rows) row.classList.toggle(STUCK_FOLDER_CLASS, row === stuck);
}

/**
 * 给一个滚动容器挂上吸顶标记。
 *
 * @param container - 滚动容器。
 * @param offset - 吸顶线距容器上沿的距离。
 * @returns 取消订阅。
 */
export function watchStuckFolders(container: HTMLElement, offset: number): () => void {
	const measure = (): void => { markStuck(container, offset); };
	container.addEventListener('scroll', measure, { passive: true });
	const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
	observer?.observe(container);
	measure();
	return () => {
		container.removeEventListener('scroll', measure);
		observer?.disconnect();
	};
}

/**
 * 给滚动容器挂上吸顶标记。
 *
 * @param container - 滚动容器的 ref。
 * @param signature - 行集合签名；变化时重挂一次，覆盖新增的行。
 * @param offset - 吸顶线距容器上沿的距离。
 * @returns 无。
 */
export function useStuckFolders(
	container: React.RefObject<HTMLElement | null>,
	signature: string,
	offset = ROW_HEIGHT,
): void {
	React.useEffect(() => {
		const element = container.current;
		if (element === null) return undefined;
		return watchStuckFolders(element, offset);
	}, [container, signature, offset]);
}

/**
 * 插件自有展开区域的过渡：基于 motion 的 AnimatePresence。
 */
import React from 'react';
import { AnimatePresence, MotionConfig, motion, useReducedMotion, type Transition } from 'motion/react';

/** 展开与收起共用的缓动。 */
const EXPAND: Transition = { duration: 0.2, ease: [0.2, 0.7, 0.2, 1] };

/** 展开区域从零高度到内容高度，透明度同步淡入；减动效时零时长。 */
export function collapseMotion(reduce: boolean | null): { readonly initial: Record<string, number>; readonly animate: Record<string, string | number>; readonly exit: Record<string, number>; readonly transition: Transition } {
	return {
		initial: { height: 0, opacity: 0 },
		animate: { height: 'auto', opacity: 1 },
		exit: { height: 0, opacity: 0 },
		transition: reduce === true ? { duration: 0 } : EXPAND,
	};
}

/**
 * 插件根部的动效配置：系统要求减少动效时由 motion 直接跳到终态。
 *
 * @param props.children - 插件内容。
 * @returns 带 motion 配置的子树。
 */
export function MotionRoot({ children }: { readonly children?: React.ReactNode }): React.ReactElement {
	return React.createElement(MotionConfig, { reducedMotion: 'user' }, children);
}

/** 折叠内容的属性。 */
export interface CollapseRegionProps {
	/** 是否展开。 */
	readonly open: boolean;
	/** 内容本身是滚动容器时，高度过渡由外层承担，内层保留滚动与高度上限。 */
	readonly scroll?: boolean | undefined;
	/** 展开时的容器元素与属性。 */
	readonly className?: string | undefined;
	readonly role?: string | undefined;
	readonly id?: string | undefined;
	readonly label?: string | undefined;
	readonly onKeyDown?: ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined;
	readonly style?: React.CSSProperties | undefined;
	readonly nodeRef?: React.Ref<HTMLDivElement> | undefined;
	readonly children?: React.ReactNode;
}

/**
 * 可展开收起的高度过渡区。收起时卸载内容，展开时从零高度与透明过渡到内容高度。
 *
 * @param props - 见 {@link CollapseRegionProps}。
 * @returns 过渡容器。
 */
export function CollapseRegion({ open, scroll = false, className, role, id, label, onKeyDown, style, nodeRef, children }: CollapseRegionProps): React.ReactElement {
	const reduce = useReducedMotion();
	const transition = collapseMotion(reduce);
	const props = scroll
		? { initial: transition.initial, animate: transition.animate, exit: transition.exit, transition: transition.transition, style: { overflow: 'clip' } }
		: { initial: transition.initial, animate: transition.animate, exit: transition.exit, transition: transition.transition, style: { overflow: 'clip', ...style } };
	return React.createElement(AnimatePresence, { initial: false, mode: 'wait' }, open && React.createElement(motion.div, { key: 'content', ...props },
		scroll
			? React.createElement('div', { className, role, id, 'aria-label': label, onKeyDown, style, ref: nodeRef }, children)
			: children));
}

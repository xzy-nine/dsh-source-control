/**
 * 提交悬浮卡片尖角的落位：按卡片与所悬停提交行的矩形计算尖角贴靠的边与偏移。
 *
 * 卡片默认位于提交行左侧并垂直居中，尖角贴在卡片右沿、垂直对准行中心；
 * 左侧空间不足使卡片落到行下方或上方、或卡片被视口钳制时，尖角改贴卡片上沿或下沿，
 * 并沿边夹在卡片范围内，继续指向提交行中心。
 */

/** 尖角的边长（px）。 */
export const CARD_ARROW_SIZE = 12;

/** 尖角相对卡片边缘的偏移（px）：菱形一半嵌在卡片内、一半伸出，形成贴住边缘的箭头。 */
const ARROW_OFFSET = -7;

/** 尖角贴靠卡片的方向：卡片相对提交行的位置决定尖角朝外的一边。 */
export type CardArrowSide = 'right' | 'left' | 'top' | 'bottom';

/** 一次尖角落位：方向与相对卡片四条边的像素偏移。 */
export interface CardArrowPlacement {
	readonly side: CardArrowSide;
	readonly top?: number;
	readonly bottom?: number;
	readonly left?: number;
	readonly right?: number;
}

/** 卡片或提交行的视口矩形；`width`/`height` 用于把尖角夹在卡片范围内。 */
export interface CardArrowRect {
	readonly top: number;
	readonly bottom: number;
	readonly left: number;
	readonly right: number;
	readonly width: number;
	readonly height: number;
}

/**
 * 把一个数夹在闭区间内。
 *
 * @param value - 待夹取的数。
 * @param min - 下界。
 * @param max - 上界。
 * @returns 夹取后的数；区间为空时取下界。
 */
function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(value, max));
}

/**
 * 计算尖角相对卡片的位置。
 *
 * @param card - 卡片相对视口的矩形。
 * @param anchor - 所悬停提交行相对视口的矩形。
 * @returns 尖角贴靠的边与偏移（px）。
 */
export function placeCardArrow(card: CardArrowRect, anchor: CardArrowRect): CardArrowPlacement {
	const anchorCenterY = (anchor.top + anchor.bottom) / 2;
	const anchorCenterX = (anchor.left + anchor.right) / 2;
	const horizontal = clamp(
		anchorCenterX - card.left - CARD_ARROW_SIZE / 2,
		0,
		Math.max(0, card.width - CARD_ARROW_SIZE),
	);
	const vertical = clamp(
		anchorCenterY - card.top - CARD_ARROW_SIZE / 2,
		0,
		Math.max(0, card.height - CARD_ARROW_SIZE),
	);
	if (card.top >= anchor.bottom - 0.5) {
		return { side: 'top', top: ARROW_OFFSET, left: horizontal };
	}
	if (card.bottom <= anchor.top + 0.5) {
		return { side: 'bottom', bottom: ARROW_OFFSET, left: horizontal };
	}
	if (card.left >= anchor.right - 0.5) {
		return { side: 'left', left: ARROW_OFFSET, top: vertical };
	}
	return { side: 'right', right: ARROW_OFFSET, top: vertical };
}

/**
 * 两次落位是否等价；等价时调用方不触发重渲染。
 *
 * @param left - 上一次落位，可能还没有。
 * @param right - 这一次落位。
 * @returns 等价时为 true。
 */
export function sameCardArrowPlacement(
	left: CardArrowPlacement | null,
	right: CardArrowPlacement | null,
): boolean {
	if (left === null) return right === null;
	if (right === null) return false;
	return left.side === right.side
		&& left.top === right.top
		&& left.bottom === right.bottom
		&& left.left === right.left
		&& left.right === right.right;
}

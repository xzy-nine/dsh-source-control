/**
 * 选中后浮出按钮的落位：在视口坐标系里挑一侧，并把按钮钳进视口内。
 *
 * 按钮按 `fixed` 定位，因此不受滚动视口与文件段的裁切；代价是位置必须自己算——既要
 * 避开刚选过的行（落在指针的反侧），又要在那一侧放不下时翻到另一侧，最后把上下边钳进
 * 视口，保证整块可见。
 */

/** 按钮与选区之间留出的间隙。 */
const GAP = 8;

/** 按钮距视口边缘的最小留白。 */
const EDGE = 8;

/** 按钮的估计高度：落位只关心它够不够站下，实际高度由样式决定。 */
const ACTION_HEIGHT = 28;

/** 一次落位的结果；坐标是 `fixed` 定位用的视口像素。 */
export interface ActionBox {
	/** 按钮上边到视口上边的距离。 */
	readonly top: number;
	/** 按钮左边到视口左边的距离。 */
	readonly left: number;
	/** 实际落在选区的哪一侧。 */
	readonly side: 'above' | 'below';
}

/** 需要落位的输入。 */
export interface ActionPlacement {
	/** 差异视图的外层：决定水平对齐。 */
	readonly host: Element;
	/** 可选中的行，按显示顺序。 */
	readonly rows: readonly Element[];
	/** 已选区间，`low`/`high` 是 `rows` 的下标。 */
	readonly range: { readonly low: number; readonly high: number };
	/** 期望的一侧：`true` 表示浮在选区上方（向下拖时指针在下方）。 */
	readonly forward: boolean;
	/** 视口尺寸；默认取 `window.innerWidth`/`innerHeight`。 */
	readonly viewport?: { readonly width: number; readonly height: number };
}

/**
 * 两次落位是否等价。
 *
 * 视口尺寸变化会重算落位，取整比较让亚像素抖动不触发重排。
 *
 * @param left - 上一次的落位，可能还没有。
 * @param right - 这一次的落位。
 * @returns 等价时为 true。
 */
export function sameBox(left: ActionBox | null, right: ActionBox | null): boolean {
	if (left === null || right === null) return left === right;
	return Math.round(left.top) === Math.round(right.top)
		&& Math.round(left.left) === Math.round(right.left)
		&& left.side === right.side;
}

/**
 * 把按钮放进视口。
 *
 * @param placement - 选区与视口尺寸。
 * @returns 落位结果；区间末端不在渲染结果里时返回 null（此时不显示按钮）。
 */
export function placeAction(placement: ActionPlacement): ActionBox | null {
	const { host, rows, range, forward } = placement;
	if (range.high >= rows.length) return null;
	const viewport = placement.viewport ?? { width: window.innerWidth, height: window.innerHeight };
	const hostBox = host.getBoundingClientRect();
	// 选区的两条边：上缘取区间首行、下缘取末行。
	const topEdge = rows[range.low].getBoundingClientRect().top;
	const bottomEdge = rows[range.high].getBoundingClientRect().bottom;
	// 期望侧：向下拖时指针停在选区下方，按钮应贴在选区上缘；向上拖则相反。
	const preferred: 'above' | 'below' = forward ? 'above' : 'below';
	/** 某一侧能站下按钮的剩余高度。 */
	const roomFor = (side: 'above' | 'below'): number => side === 'above'
		? topEdge - GAP - EDGE
		: viewport.height - EDGE - (bottomEdge + GAP);
	const other: 'above' | 'below' = preferred === 'above' ? 'below' : 'above';
	// 期望侧站不下、而另一侧更宽裕时才翻侧：用户已用拖动方向表达了意图。
	const side: 'above' | 'below' = roomFor(preferred) >= ACTION_HEIGHT || roomFor(other) <= roomFor(preferred)
		? preferred
		: other;
	const desired = side === 'above' ? topEdge - GAP - ACTION_HEIGHT : bottomEdge + GAP;
	// 钳进视口：上边不小于留白，下边不超出视口。
	const top = Math.max(EDGE, Math.min(desired, viewport.height - EDGE - ACTION_HEIGHT));
	const left = Math.max(EDGE, hostBox.left + EDGE);
	return { top, left, side };
}

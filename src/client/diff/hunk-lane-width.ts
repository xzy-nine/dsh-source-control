/**
 * 分段暂存轨道的几何常量。
 *
 * 轨道宽度同时决定轨道自身的位置与差异正文为它让出的列缝；两处都消费同一个常量生成的 CSS 变量。
 */

/** 轨道宽度（像素）：18px 图标按钮两侧各留 1px。 */
export const HUNK_LANE_WIDTH = 20;

/** 轨道让出的 CSS 规则：写在差异页根元素的 style 上，供轨道与正文两处样式共同消费。 */
export const HUNK_LANE_VARS: Readonly<Record<string, string>> = {
	'--sc-hunk-lane-width': `${HUNK_LANE_WIDTH}px`,
};

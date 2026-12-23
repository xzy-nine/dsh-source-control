/**
 * 工具调用扫描的退避常量与间隔判据。
 */

/** 工具调用触发的扫描初时间隔（毫秒）。 */
export const TOOL_SCAN_THROTTLE_MS = 3000;

/** 连续无通知时扫描间隔的增长倍率。 */
export const TOOL_SCAN_BACKOFF_FACTOR = 2;

/** 扫描间隔的后延上限（毫秒）：与兜底轮询的默认间隔一致。 */
export const TOOL_SCAN_BACKOFF_MAX_MS = 120_000;

/**
 * 算出下一次工具调用扫描的间隔。
 *
 * 有通知即回到初值；没有通知按倍率后延，不超过 {@link TOOL_SCAN_BACKOFF_MAX_MS}。
 *
 * @param current - 当前间隔毫秒数。
 * @param notified - 本轮是否发过通知。
 * @param initial - 初时间隔毫秒数。
 * @returns 下一次的间隔毫秒数。
 */
export function nextToolScanDelay(current: number, notified: boolean, initial: number): number {
	if (notified) return initial;
	return Math.min(TOOL_SCAN_BACKOFF_MAX_MS, current * TOOL_SCAN_BACKOFF_FACTOR);
}

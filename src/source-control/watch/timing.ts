/**
 * 监视定时器的重排与撤销。
 */

import type { Timer, WatcherState } from './state.js';

/**
 * 重排一个延迟定时器，并让它不阻止进程退出。
 *
 * @param state - 监视状态，提供定时器字段的归属。
 * @param current - 当前定时器；为 null 时没有要撤销的。
 * @param delayMs - 延迟毫秒数。
 * @param run - 到期动作。
 * @returns 新的定时器。
 */
export function rearm(state: WatcherState, current: Timer | null, delayMs: number, run: () => void): Timer {
	if (current !== null) clearTimeout(current);
	const timer = setTimeout(run, delayMs);
	if (typeof timer.unref === 'function') timer.unref();
	return timer;
}

/**
 * 撤销一个定时器。
 *
 * @param timer - 当前定时器；为 null 时没有要撤销的。
 * @returns null，供调用方直接写回字段。
 */
export function cancel(timer: Timer | null): null {
	if (timer !== null) clearTimeout(timer);
	return null;
}

/**
 * 取两个截止时刻里较早的那一个。
 *
 * @param a - 第一个截止时刻；null 表示不存在。
 * @param b - 第二个截止时刻；null 表示不存在。
 * @returns 较早的截止时刻；两者都不存在时为 null。
 */
export function earliest(a: number | null, b: number | null): number | null {
	if (a === null) return b;
	if (b === null) return a;
	return Math.min(a, b);
}

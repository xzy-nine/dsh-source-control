/**
 * 文件改动事件的判据：把会话事件折算成「已落地的写入/编辑」，并判定它是否落在某个仓库内。
 *
 * 事件来源是客户端会话事件窗口（tool/call + tool/result，以及 run_code 内嵌套调用的
 * tool/ptc-dispatch-start + tool/ptc-dispatch）。只有拿到结果、且结果非错误的调用才算写入已落地。
 * 本模块无任何导入，供 hook 与单元测试直接使用。
 */

/** 两次事件驱动的自动重载之间的最小间隔（毫秒）。 */
export const AUTO_REFRESH_COOLDOWN_MS = 5000;

/** 定时抓取的默认间隔（秒）。 */
export const AUTO_FETCH_PERIOD_SECONDS_DEFAULT = 180;

/** 定时抓取间隔的下限与上限（秒）。 */
export const AUTO_FETCH_PERIOD_SECONDS_MIN = 10;
export const AUTO_FETCH_PERIOD_SECONDS_MAX = 3600;

/**
 * 连续无新引用时抓取间隔的后延上限（秒）。
 *
 * 抓取的固定开销在秒级，而远端多数轮次没有新提交；无变化时按倍数后延能把绝大多数往返省掉，
 * 上限仍保证离开一段时间后能自己发现变化。
 */
export const AUTO_FETCH_BACKOFF_MAX_SECONDS = 1800;

/** 过期缓存的清理周期（毫秒）。 */
export const CLEANUP_INTERVAL_MS = 300000;

/*
 * 兜底轮询覆盖事件窗口之外的写入（其它会话、其它工作区、编辑器、终端），是事件驱动之外的定期校对。
 * 页签可见时按快档跑，不可见时退回慢档以省资源。
 */

/** 兜底轮询间隔的下限与上限（秒）；越界的设置值收拢到区间内。 */
export const FALLBACK_POLL_SECONDS_MIN = 5;
export const FALLBACK_POLL_SECONDS_MAX = 600;

/** 缓存清理周期的下限与上限（秒）。 */
export const CLEANUP_PERIOD_SECONDS_MIN = 30;
export const CLEANUP_PERIOD_SECONDS_MAX = 3600;

/** 缓存清理的默认周期（秒）。 */
export const CLEANUP_PERIOD_SECONDS_DEFAULT = 300;

/** 兜底轮询间隔（页签可见）的默认秒数。 */
export const FALLBACK_POLL_ACTIVE_SECONDS_DEFAULT = 10;

/** 兜底轮询间隔（页签不可见）的默认秒数。 */
export const FALLBACK_POLL_INTERVAL_SECONDS_DEFAULT = 120;

/**
 * 把秒数收敛到给定区间。
 *
 * 与 {@link autoFetchPeriodMs} 同一风格：设置值越界时收拢而非拒绝，非有限数取默认值。
 *
 * @param seconds - 设置里的秒数。
 * @param min - 下限（秒）。
 * @param max - 上限（秒）。
 * @param fallback - 非有限数时的取值（秒）。
 * @returns 收敛后的秒数。
 */
export function clampSeconds(seconds: number, min: number, max: number, fallback: number): number {
	const value = Number.isFinite(seconds) ? Math.round(seconds) : fallback;
	return Math.min(max, Math.max(min, value));
}

/**
 * 兜底轮询间隔（毫秒）按设置换算。
 *
 * @param seconds - 设置里的秒数。
 * @param active - 是否取页签可见的快档。
 * @returns 间隔毫秒数。
 */
export function fallbackPollMs(seconds: number, active: boolean): number {
	const clamped = clampSeconds(
		seconds,
		FALLBACK_POLL_SECONDS_MIN,
		FALLBACK_POLL_SECONDS_MAX,
		active ? FALLBACK_POLL_ACTIVE_SECONDS_DEFAULT : FALLBACK_POLL_INTERVAL_SECONDS_DEFAULT,
	);
	return clamped * 1000;
}

/**
 * 兜底轮询的间隔（毫秒）：页签不可见时的慢档。 */
export const FALLBACK_POLL_INTERVAL_MS = 120000;

/** 兜底轮询的间隔（毫秒）：页签可见且窗口聚焦时的快档。 */
export const FALLBACK_POLL_ACTIVE_MS = 10000;

/**
 * 兜底轮询的第几次观测可以判定变化已稳定。
 *
 * 克隆等长时间写盘期间，外层仓库会把正在增长的目录树整体列为未跟踪文件；
 * 连续两次读到同一份签名才认为变化已停止。
 */
export const FALLBACK_STABLE_OBSERVATIONS = 2;

/**
 * 兜底轮询在给定档位下判定变化已稳定所需的观测次数。
 *
 * 快档（页签可见且窗口聚焦）为 1 次：间隔本身已足够短，再要求两次会让重载延迟翻倍到 2× 间隔。
 * 慢档沿用 {@link FALLBACK_STABLE_OBSERVATIONS}。
 *
 * @param active - 是否处于快档。
 * @returns 所需观测次数。
 */
export function stableObservationsRequired(active: boolean): number {
	return active ? 1 : FALLBACK_STABLE_OBSERVATIONS;
}

/**
 * 兜底轮询是否应触发重载。
 *
 * @param signature - 本次读到的签名。
 * @param lastSeen - 上一次读到的签名；首次读取为空串。
 * @param loaded - 面板当前已加载的签名。
 * @param seenCount - 已连续读到该签名的次数。
 * @returns 应重载时为 true。
 */
export function shouldFallbackRefresh(signature: string, lastSeen: string, loaded: string, seenCount: number): boolean {
	if (lastSeen === '' || signature !== lastSeen) return false;
	if (signature === loaded) return false;
	return seenCount >= FALLBACK_STABLE_OBSERVATIONS;
}

/**
 * 到达的事件是否应触发自动刷新。
 *
 * @param lastRefreshAt - 上一次自动刷新时间戳；从未刷新时为 0。
 * @param now - 当前时间戳。
 * @returns 距上次刷新已达冷却时间时为 true。
 */
export function isAutoRefreshDue(lastRefreshAt: number, now: number): boolean {
	return now - lastRefreshAt >= AUTO_REFRESH_COOLDOWN_MS;
}

/**
 * 抓取间隔设置值换算为毫秒，越界时收拢到区间内。
 *
 * @param seconds - 设置里的秒数；非有限数时用默认值。
 * @returns 间隔毫秒数。
 */
export function autoFetchPeriodMs(seconds: number): number {
	const value = Number.isFinite(seconds) ? Math.round(seconds) : AUTO_FETCH_PERIOD_SECONDS_DEFAULT;
	const clamped = Math.min(AUTO_FETCH_PERIOD_SECONDS_MAX, Math.max(AUTO_FETCH_PERIOD_SECONDS_MIN, value));
	return clamped * 1000;
}

/**
 * 下一次抓取前应等待的毫秒数。
 *
 * 无变化时按倍数后延，上限取「设置的基础周期」与 {@link AUTO_FETCH_BACKOFF_MAX_SECONDS} 的较大者：
 * 基础周期本身已超过上限时按设置走，不把用户的选择压小。有变化即复位到基础周期，使下一轮
 * 重新按最短间隔观察。
 *
 * @param currentMs - 本轮的间隔毫秒数。
 * @param baseMs - 设置给出的基础间隔毫秒数。
 * @param changed - 本轮抓取是否拉回了新引用。
 * @returns 下一次抓取前的等待毫秒数。
 */
export function nextAutoFetchPeriodMs(currentMs: number, baseMs: number, changed: boolean): number {
	const ceiling = Math.max(baseMs, AUTO_FETCH_BACKOFF_MAX_SECONDS * 1000);
	if (changed) return baseMs;
	return Math.min(ceiling, Math.max(baseMs, currentMs * 2));
}

/**
 * 一条缓存记录是否已过期。
 *
 * @param at - 记录写入时间戳。
 * @param now - 当前时间戳。
 * @returns 已达清理周期时为 true。
 */
export function isCacheExpired(at: number, now: number): boolean {
	return now - at >= CLEANUP_INTERVAL_MS;
}

/**
 * 并发上限执行器：按提交顺序启动任务，同时在跑的不超过上限。
 *
 * 与子进程无关，只约束提交节奏；批量取数用它摊平一次下发的全部路径。
 *
 * 调度与占用统计委托给 `p-limit`，这里只保留 `stats` 与变化通知的适配。
 */
import pLimit from 'p-limit';

/** 限流器的当前占用。 */
export interface LimiterStats {
	/** 已占用额度、正在执行的任务数。 */
	readonly running: number;
	/** 排队等待额度的任务数。 */
	readonly waiting: number;
}

/** 限流器的执行形态；`stats` 供运行态展示读取当前占用。 */
export type Limiter = (<T>(task: () => Promise<T>) => Promise<T>) & { readonly stats: () => LimiterStats };

/**
 * 创建一个并发上限执行器。
 *
 * 任务成功或失败都归还额度；排队按提交顺序先进先出。
 *
 * @param max - 并发上限；小于 1 时按 1 处理。
 * @param onChange - 占用或排队变化时的回调；省略时不通知。
 * @returns 以限流方式执行任务的函数。
 */
export function createLimiter(max: number, onChange?: () => void): Limiter {
	const limit = Math.max(1, Math.floor(max));
	const queue = pLimit(limit);
	const limiter = async <T>(task: () => Promise<T>): Promise<T> => {
		const waitingBefore = queue.pendingCount;
		const running = queue(task);
		if (queue.pendingCount > waitingBefore) onChange?.();
		try {
			return await running;
		} finally {
			onChange?.();
		}
	};
	return Object.assign(limiter, {
		stats: (): LimiterStats => ({ running: queue.activeCount, waiting: queue.pendingCount }),
	});
}

/**
 * 合并窗口定时器：任一时刻最多排一个任务，窗口内的重复请求不延长窗口。
 *
 * 运行时无平台依赖，宿主与客户端各自打包。窗口调度委托给 `throttle-debounce`
 * 的尾沿节流；宿主侧需要不阻止进程退出的调用方保留带 `unref` 的本地定时器。
 */
import { throttle } from 'throttle-debounce';

/** 合并窗口定时器。 */
export interface CoalesceTimer {
	/** 当前是否已排队。 */
	readonly pending: () => boolean;
	/** 排一次；已在排队时忽略。 */
	readonly schedule: () => void;
	/** 撤掉排队的定时器。 */
	readonly cancel: () => void;
}

/**
 * 建立一个合并窗口定时器。
 *
 * @param delayMs - 合并窗口毫秒数。
 * @param run - 窗口结束后的动作。
 * @param unref - 是否让定时器不阻止进程退出；`true` 时保留带 `unref` 的本地定时器，
 * 因为 `throttle-debounce` 不暴露底层定时器。浏览器半边的定时器没有该能力。
 * @returns 定时器。
 */
export function createCoalesceTimer(delayMs: number, run: () => void, unref = false): CoalesceTimer {
	if (unref) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		return {
			pending: () => timer !== undefined,
			schedule: () => {
				if (timer !== undefined) return;
				timer = setTimeout(() => {
					timer = undefined;
					run();
				}, delayMs);
				(timer as unknown as { unref?: () => void }).unref?.();
			},
			cancel: () => {
				if (timer !== undefined) {
					clearTimeout(timer);
					timer = undefined;
				}
			},
		};
	}
	let queued = false;
	const make = () => throttle(delayMs, () => {
		queued = false;
		run();
	}, { noLeading: true, noTrailing: false });
	let fn = make();
	return {
		pending: () => queued,
		schedule: () => {
			if (queued) return;
			queued = true;
			fn();
		},
		cancel: () => {
			queued = false;
			fn.cancel();
			// `throttle-debounce` 的 cancel 不清内部节流时钟，重建实例让下一次 schedule 立即起新窗口。
			fn = make();
		},
	};
}

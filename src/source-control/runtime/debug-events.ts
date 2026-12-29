/**
 * 调试信息的变更通知：合并窗口内的多次变更只推一次，订阅方据此重读快照。
 *
 * 发出方是宿主运行态计数的变化点：子进程起止、只读并发占用、操作起止、工作区与缓存登记变化。
 * 快照本身仍由 `api/debug-info.ts` 的 `debugSnapshot()` 读取，通知不带数据。
 */
import { createCoalesceTimer } from '../../shared/coalesce-timer.js';
import { createListenerSet } from '../../shared/listener-set.js';

/** 合并窗口毫秒数：一次刷新会连续起停多个子进程与操作，窗口内只推一帧。 */
const COALESCE_MS = 200;

const subscribers = createListenerSet<() => void>();

const timer = createCoalesceTimer(COALESCE_MS, () => {
	for (const listener of subscribers.snapshot()) {
		try {
			listener();
		} catch {
			/* 单个订阅方失败不阻断其他订阅方 */
		}
	}
}, true);

/**
 * 通知订阅方调试信息可能已变化。
 *
 * 多次调用在合并窗口内只触发一次推送。
 *
 * @returns 无。
 */
export function notifyDebugChanged(): void {
	if (subscribers.snapshot().length === 0) return;
	timer.schedule();
}

/**
 * 订阅调试信息变更。
 *
 * @param listener - 变更回调。
 * @returns 取消订阅的函数；最后一个订阅取消后撤掉排队的推送。
 */
export function onDebugChanged(listener: () => void): () => void {
	subscribers.add(listener);
	return () => {
		subscribers.delete(listener);
		if (subscribers.snapshot().length === 0) timer.cancel();
	};
}

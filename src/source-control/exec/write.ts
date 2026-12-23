/**
 * 仓库写事件的订阅与分发。
 *
 * 判据是「写命令跑完了」，不是「退出码为 0」：冲突合并、拣选冲突与变基停下都以非零退出，
 * 但仓库已被改动（建立了待合并状态与未解决条目），此时仍必须通知。通知不携带数据，由接收方
 * 自行重读。
 */
import type { GitRuntimeState, WriteSurface } from './state.js';

/**
 * 订阅仓库写操作。
 *
 * @param listener - 写命令结束后调用，参数为仓库路径与影响面。
 * @param state - 运行期状态。
 * @returns 取消订阅。
 */
export function onRepositoryWriteIn(state: GitRuntimeState, listener: (repo: string, surface: WriteSurface) => void): () => void {
	state.writeListeners.add(listener);
	return () => { state.writeListeners.delete(listener); };
}

/**
 * 通知一次仓库写操作。
 *
 * @param cwd - 工作目录，调用方给出的原样写法。
 * @param surface - 影响面。
 * @param state - 运行期状态。
 * @returns 无。
 */
export function notifyWrite(state: GitRuntimeState, cwd: string, surface: WriteSurface): void {
	for (const listener of state.writeListeners) {
		try {
			listener(cwd, surface);
		} catch {
			/* 观察者自身的异常不影响命令结果 */
		}
	}
}

/**
 * 通知一次仓库写入事件。
 *
 * 供以 {@link GitOptions.quietWrite} 执行、事后才确认确有改动的命令补发。补发者已确认改动了
 * 引用或历史，因此按 `history` 通知。
 *
 * @param repo - 仓库路径。
 * @returns 无。
 */
export function notifyRepositoryWriteIn(state: GitRuntimeState, repo: string): void {
	notifyWrite(state, repo, 'history');
}

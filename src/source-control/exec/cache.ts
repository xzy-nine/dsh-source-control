/**
 * 只读结果缓存与只读闸门。
 */
import type { LimiterStats } from '../runtime/limiter.js';
import { normalizeRepo } from './commands.js';
import type { GitResult, GitRuntimeState } from './state.js';

/**
 * 结果缓存的条数上限。
 *
 * 游标分页的每页 key 都不同（含起始 hash），且取回后不会再读第二次；不设上限时翻几百页就会
 * 把每页结果永久留在宿主内存里。上限按「同时活跃的查询数」定，够覆盖面板的重复读，又不随
 * 翻页数增长。
 */
const MAX_CACHE_ENTRIES = 64;

/**
 * 只读子命令的结果缓存时长。
 *
 * 面板在编辑期间会按节拍反复读同一份不变的数据；一次 git 约 70–90ms，若调用间隔大于
 * 执行时间，在途复用命不中，缓存按节拍命中即可避免整轮重复起进程。
 */
const CACHE_TTL_MS = 200;

/**
 * 写入一条只读结果，并维持缓存上限。
 *
 * 淘汰顺序：先删过期项，仍超上限时按插入序删最旧。Map 保持插入序，因此无需额外维护 LRU 链。
 *
 * @param key - 缓存键。
 * @param result - 结果。
 * @param state - 运行期状态。
 * @returns 无。
 */
export function setCachedResult(state: GitRuntimeState, key: string, result: GitResult): void {
	const now = Date.now();
	state.resultCache.set(key, { result, expiresAt: now + CACHE_TTL_MS });
	if (state.resultCache.size <= MAX_CACHE_ENTRIES) return;
	for (const [existing, entry] of state.resultCache) {
		if (state.resultCache.size <= MAX_CACHE_ENTRIES) break;
		if (entry.expiresAt <= now) state.resultCache.delete(existing);
	}
	while (state.resultCache.size > MAX_CACHE_ENTRIES) {
		const oldest = state.resultCache.keys().next();
		if (oldest.done === true) break;
		state.resultCache.delete(oldest.value);
	}
}

/**
 * 清掉某个仓库的只读缓存。
 *
 * 失效范围含该路径的所有祖先：子模块的写会改变父仓库 `status` 的结果（父仓库把子模块的
 * 内部改动记成自身的一条条目），因此子模块目录下的写必须让父仓库的缓存一并失效。
 * 链接工作树与主仓库共用 git 公共目录，两者的状态互为镜像，同样由前缀关系覆盖。
 *
 * @param repo - 规范化后的仓库路径。
 * @param state - 运行期状态。
 * @returns 无。
 */
export function invalidateRepo(state: GitRuntimeState, repo: string): void {
	for (const key of state.resultCache.keys()) {
		// 键形如 `<仓库>\0<参数>`：取仓库部分与各祖先前缀比对。
		const separator = key.indexOf('\u0000');
		if (separator === -1) continue;
		const cached = key.slice(0, separator);
		if (cached === repo || repo.startsWith(`${cached}/`) || cached.startsWith(`${repo}/`)) {
			state.resultCache.delete(key);
		}
	}
}

/**
 * 只读命令的全局并发上限。
 *
 * 发现、补齐与同步三处扇出会同时压上大量文件系统读与 git 子进程，而 libuv 线程池只有 4 个
 * 线程。上限取 8：够覆盖一次多仓库刷新，又不至于让等待队列长到用户可感知。写命令不入此闸门。
 */
const READ_CONCURRENCY = 8;

/**
 * 只读命令闸门的当前占用与上限。
 *
 * @param state - 运行期状态。
 * @returns 上限、已占额度与排队数。
 */
export function readGateStatsIn(state: GitRuntimeState): LimiterStats & { readonly limit: number } {
	return { ...state.readGate.stats(), limit: READ_CONCURRENCY };
}

/**
 * 作废一个仓库的只读结果缓存。
 *
 * 供「按外部变化作废全部缓存」的调用方使用：写命令的失效在 {@link runGit} 里已经自动发生，
 * 但插件之外的写（别的进程、编辑器、外部命令）不经过执行层，只有显式调用才能让这一层跟上。
 *
 * @param repo - 仓库路径。
 * @param state - 运行期状态。
 * @returns 无。
 */
export function invalidateReadCacheIn(state: GitRuntimeState, repo: string): void {
	invalidateRepo(state, normalizeRepo(repo));
}

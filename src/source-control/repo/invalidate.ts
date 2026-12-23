/**
 * 缓存作废的唯一入口：把执行层、仓库事实层、宿主响应缓存与发现缓存一并清掉。
 *
 * 四层缓存必须一起作废：只清响应缓存会让只读结果缓存与仓库事实缓存继续回投旧值，
 * 表现为「点了刷新还是旧数据」。作废范围只含目标仓库及其祖先与后代，无关仓库保留。
 *
 * 两个来源共用这一处：用户主动刷新发的 `invalidateCache` 命令，以及取数命令自带的
 * `fresh` 参数——后者让「作废 + 取数」合成一趟往返。
 */
import { invalidateReadCache } from '../git-exec.js';
import { invalidateRepo } from '../git/host-cache.js';
import { invalidateRepoFacts } from '../git/repo-facts.js';
import { invalidateDiscoveryCacheFor } from './repo-discovery.js';
import { resetToolScanBackoff } from '../repo-watcher.js';

/** 作废的选项。 */
export interface InvalidateOptions {
	/**
	 * 是否把工具调用扫描的退避复位。
	 *
	 * 用户手动刷新要复位（接下来的工具活动按初时间隔重取）；取数命令自带的 `fresh` 只是
	 * 要读当前值，不该顺带改变后台扫描的节奏。
	 */
	readonly resetScanBackoff?: boolean;
}

/**
 * 作废一个仓库的四层缓存。
 *
 * @param repo - 仓库路径。
 * @param options - 见 {@link InvalidateOptions}。
 * @returns 无。
 */
export function invalidateAllCaches(repo: string, options: InvalidateOptions = {}): void {
	invalidateRepo(repo);
	invalidateReadCache(repo);
	invalidateRepoFacts(repo);
	invalidateDiscoveryCacheFor(repo);
	if (options.resetScanBackoff !== false) resetToolScanBackoff();
}

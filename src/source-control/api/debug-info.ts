/**
 * 调试信息：汇总宿主进程的运行态，供设置面板的「调试信息」页签读取。
 *
 * 全部数字取自各模块的内存计数，不额外起 git 子进程：诊断一个「看不到变化」的现场时，
 * 最不能接受的就是诊断本身改变现场。
 */
import type { DebugInfo } from '../../shared/debug-info.js';
import { cacheUsage } from '../git/host-cache.js';
import { childRuntimeStats } from '../runtime/host-runtime.js';
import { isGitIdle, readGateStats, runningOperationInfos } from '../git-exec.js';
import { currentLogFile, logRoot } from '../log/logger.js';
import { workspaceRuntimeInfo } from '../repo-watcher.js';
import { repositoryCount, workspaceCount } from '../repo/repo-watch-registry.js';
import { unsafeRepositories } from '../git/unsafe-repos.js';

/**
 * 拼装运行态载荷。
 *
 * @returns 子进程、闸门、在跑操作、工作区、监视范围、缓存与日志位置的当前值。
 */
export function debugSnapshot(): DebugInfo {
	return {
		children: childRuntimeStats(),
		gate: readGateStats(),
		operations: runningOperationInfos(),
		idle: isGitIdle(),
		workspaces: workspaceRuntimeInfo(),
		repositories: repositoryCount(),
		watchedWorkspaces: workspaceCount(),
		unsafe: [...unsafeRepositories()].map(([repo, directory]) => ({ repo, directory })),
		cache: cacheUsage(),
		logDir: logRoot(),
		currentLogFile: currentLogFile(),
	};
}
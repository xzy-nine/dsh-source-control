/**
 * git 执行层的入口：默认运行期归属与对外接口。
 *
 * 一次调用的缓存、在途复用、只读闸门与日志在 `exec/run.ts`，在跑操作与空闲判定在
 * `exec/operations.ts`，命令形态判定在 `exec/commands.ts`，子进程环境在 `exec/environment.ts`。
 * 上层的工作区操作与子模块操作共用这里的 {@link runGit}。
 */
import { cancellableKeys, terminateAllChildren, terminateCancellable } from './runtime/host-runtime.js';
import type { DebugOperation } from '../shared/debug-info.js';
import type { LimiterStats } from './runtime/limiter.js';
import { gitEnvironmentIn } from './exec/environment.js';
import { createGitRuntimeState } from './exec/state.js';
import type { GitOptions, GitResult, GitRuntimeState, WriteSurface } from './exec/state.js';
import { gitInPathBatchesIn, gitOrThrowIn, runGitAttemptIn, runGitIn } from './exec/run.js';
import {
	isGitIdleIn, isLocalSettledIn, runningOperationInfosIn, whenGitIdleIn, whenLocalSettledIn,
} from './exec/operations.js';
import { invalidateReadCacheIn, readGateStatsIn } from './exec/cache.js';
import { notifyRepositoryWriteIn, onRepositoryWriteIn } from './exec/write.js';
import { attachHostCacheInvalidation } from './git/host-cache.js';
import { attachRepoFactsInvalidation } from './git/repo-facts.js';
import { attachDiscoveryCacheInvalidation } from './repo/repo-discovery-cache.js';
export { describeGitArgs, describeMaskedArgs, pathBatches } from './exec/args.js';
export { isProbeCommand, normalizeRepo } from './exec/commands.js';
export type { GitOptions, GitResult, WriteSurface } from './exec/state.js';

/**
 * 终止所有在跑的 git 子进程。
 *
 * Windows 上父进程退出不会连带结束子进程，遗留的 git.exe 会持有仓库句柄并占 CPU。
 * 终止按受管进程范围下发，整棵进程树一并结束。
 *
 * @returns 无。
 */
export function killRunningGit(): void {
	terminateAllChildren();
}

/**
 * 停止一次可停止的 git 操作。
 *
 * 用户手动停止的入口：整棵进程树被终止，等待该子进程的调用方因此立即得到失败结果，
 * 不会一直挂着。本地命令与联网命令都可停止，是否可停在发起侧决定。
 *
 * @param key - 停止键。
 * @returns 实际终止的子进程数；为 0 表示该操作已经结束。
 */
export function cancelGitOperation(key: string): number {
	return terminateCancellable(key);
}

/**
 * 当前在跑的可停止操作键。
 *
 * @returns 停止键列表。
 */
export function runningCancellableKeys(): string[] {
	return cancellableKeys();
}

/* 宿主退出与终止信号下都收尾；重复调用无副作用。 */
process.once('exit', killRunningGit);
process.once('SIGINT', killRunningGit);
process.once('SIGTERM', killRunningGit);
process.once('beforeExit', killRunningGit);

/** git 执行层对外能力面：一份运行期状态绑定出的全部操作。 */
export interface GitRuntime {
	readonly runGit: (args: readonly string[], cwd: string, options?: GitOptions) => Promise<GitResult>;
	readonly gitOrThrow: (args: readonly string[], cwd: string) => Promise<string>;
	readonly runGitAttempt: (args: readonly string[], repo: string) => Promise<string | null>;
	readonly gitInPathBatches: (repo: string, argsOf: (batch: readonly string[]) => string[], paths: readonly string[]) => Promise<string>;
	readonly whenGitIdle: (repo?: string, signal?: AbortSignal) => Promise<void>;
	readonly whenLocalSettled: (repo?: string, signal?: AbortSignal) => Promise<void>;
	readonly isGitIdle: (repo?: string) => boolean;
	readonly isLocalSettled: (repo?: string) => boolean;
	readonly onRepositoryWrite: (listener: (repo: string, surface: WriteSurface) => void) => () => void;
	readonly notifyRepositoryWrite: (repo: string) => void;
	readonly invalidateReadCache: (repo: string) => void;
	readonly runningOperationInfos: () => DebugOperation[];
	readonly readGateStats: () => LimiterStats & { readonly limit: number };
}

/** 造一份独立的 git 执行层运行期；每个插件实例一份。 */
export function createGitRuntime(): GitRuntime {
	const state = createGitRuntimeState();
	const runtime: GitRuntime = {
		runGit: (args, cwd, options) => runGitIn(state, args, cwd, options),
		gitOrThrow: (args, cwd) => gitOrThrowIn(state, args, cwd),
		runGitAttempt: (args, repo) => runGitAttemptIn(state, args, repo),
		gitInPathBatches: (repo, argsOf, paths) => gitInPathBatchesIn(state, repo, argsOf, paths),
		whenGitIdle: (repo, signal) => whenGitIdleIn(state, repo, signal),
		whenLocalSettled: (repo, signal) => whenLocalSettledIn(state, repo, signal),
		isGitIdle: (repo) => isGitIdleIn(state, repo),
		isLocalSettled: (repo) => isLocalSettledIn(state, repo),
		onRepositoryWrite: (listener) => onRepositoryWriteIn(state, listener),
		notifyRepositoryWrite: (repo) => { notifyRepositoryWriteIn(state, repo); },
		invalidateReadCache: (repo) => { invalidateReadCacheIn(state, repo); },
		runningOperationInfos: () => runningOperationInfosIn(state),
		readGateStats: () => readGateStatsIn(state),
	};
	/*
	 * 宿主缓存、仓库事实与发现缓存的作废监听挂在运行期自身上：监听器与 runGit 读同一份
	 * writeListeners，懒建的默认运行期与插件实例的运行期都覆盖到，不依赖调用方记得挂载。
	 */
	attachHostCacheInvalidation(runtime);
	attachRepoFactsInvalidation(runtime);
	attachDiscoveryCacheInvalidation(runtime);
	return runtime;
}

/** 进程内默认的 git 运行期；由插件入口在装载时替换为实例自己的那一份。 */
let defaultGitRuntime: GitRuntime | undefined;

/** 取当前默认的 git 运行期；未显式设置时懒建一份。 */
export function defaultGit(): GitRuntime {
	if (defaultGitRuntime === undefined) defaultGitRuntime = createGitRuntime();
	return defaultGitRuntime;
}

/**
 * 替换默认的 git 运行期。
 *
 * @param runtime - 新的运行期；传 undefined 归还懒建的那一份。
 */
export function setDefaultGitRuntime(runtime: GitRuntime | undefined): void {
	defaultGitRuntime = runtime;
}

/** 运行一次 git。 */
export function runGit(args: readonly string[], cwd: string, options?: GitOptions): Promise<GitResult> {
	return defaultGit().runGit(args, cwd, options);
}

/** 运行一次 git，失败时抛出携带 stderr 的错误。 */
export function gitOrThrow(args: readonly string[], cwd: string): Promise<string> {
	return defaultGit().gitOrThrow(args, cwd);
}

/** 执行一条 git 命令，把失败折成可读文本而不抛错。 */
export function runGitAttempt(args: readonly string[], repo: string): Promise<string | null> {
	return defaultGit().runGitAttempt(args, repo);
}

/** 分批执行一条带路径参数的 git 命令，逐批串行。 */
export function gitInPathBatches(repo: string, argsOf: (batch: readonly string[]) => string[], paths: readonly string[]): Promise<string> {
	return defaultGit().gitInPathBatches(repo, argsOf, paths);
}

/** 等到没有写操作在跑。 */
export function whenGitIdle(repo?: string, signal?: AbortSignal): Promise<void> {
	return defaultGit().whenGitIdle(repo, signal);
}

/** 等到没有会改写本地状态的操作在跑。 */
export function whenLocalSettled(repo?: string, signal?: AbortSignal): Promise<void> {
	return defaultGit().whenLocalSettled(repo, signal);
}

/** 是否没有写操作在跑。 */
export function isGitIdle(repo?: string): boolean {
	return defaultGit().isGitIdle(repo);
}

/** 是否没有会改写本地状态的操作在跑。 */
export function isLocalSettled(repo?: string): boolean {
	return defaultGit().isLocalSettled(repo);
}

/** 订阅仓库写操作。 */
export function onRepositoryWrite(listener: (repo: string, surface: WriteSurface) => void): () => void {
	return defaultGit().onRepositoryWrite(listener);
}

/** 通知一次仓库写入事件。 */
export function notifyRepositoryWrite(repo: string): void {
	defaultGit().notifyRepositoryWrite(repo);
}

/** 作废一个仓库的只读结果缓存。 */
export function invalidateReadCache(repo: string): void {
	defaultGit().invalidateReadCache(repo);
}

/** 读取在跑操作的快照。 */
export function runningOperationInfos(): DebugOperation[] {
	return defaultGit().runningOperationInfos();
}

/** 只读命令闸门的当前占用与上限。 */
export function readGateStats(): LimiterStats & { readonly limit: number } {
	return defaultGit().readGateStats();
}

/** 子进程环境；默认运行期的那一份。 */
export function gitEnvironment(readOnly = false): NodeJS.ProcessEnv {
	return gitEnvironmentIn(createDefaultGitState(), readOnly);
}

let sharedGitState: GitRuntimeState | undefined;
function createDefaultGitState(): GitRuntimeState {
	if (sharedGitState === undefined) sharedGitState = createGitRuntimeState();
	return sharedGitState;
}

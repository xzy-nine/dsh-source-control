/**
 * 执行一次 git 调用：缓存、在途复用、只读闸门与日志。
 */
import { runCollect } from '../runtime/host-runtime.js';
import { countSpawnInScope, currentAbortSignal } from '../runtime/refresh-scope.js';
import { isBrokenSubmoduleFailure, withIgnoredSubmoduleDirt } from '../git/submodule-failure.js';
import { logDebug, logInfo, logTrace, logWarn } from '../log/logger.js';
import { failureLogTail } from '../log/log-format.js';
import { errorText } from '../../shared/error-text.js';
import { unsafeRepositoryOf } from '../../shared/safe-directory.js';
import { noteUnsafeRepository, unsafeFailureOf } from '../git/unsafe-repos.js';
import { describeGitArgs, pathBatches } from './args.js';
import {
	dependsOnWorktree, isProbeCommand, isReadOnly, kindOf, normalizeRepo, writeSurfaceOf,
} from './commands.js';
import { invalidateRepo, setCachedResult } from './cache.js';
import { gitEnvironmentIn } from './environment.js';
import { endOperation, startOperation } from './operations.js';
import { checkCallRate } from './rate.js';
import type { GitOptions, GitResult, GitRuntimeState } from './state.js';
import { notifyWrite } from './write.js';

/**
 * 失败文本是「目录属于其他用户」时记下该仓库。
 *
 * 记下之后同一仓库的调用直接返回同一条失败而不起子进程，直到用户授权该目录或显式重试。
 *
 * @param stderr - git 的标准错误。
 * @param cwd - 该次调用的工作目录。
 * @returns 无。
 */
export function noteUnsafeFrom(stderr: string, cwd: string): void {
	const unsafe = unsafeRepositoryOf(stderr);
	if (unsafe !== null) noteUnsafeRepository(cwd, unsafe.directory);
}

/**
 * 运行一次 git。
 *
 * 子进程无法启动（git 不在 PATH、工作目录不存在）时不抛错，而是以退出码 -1 与
 * stderr 为异常文本返回，使调用方的错误处理与 git 自身失败走同一条路径。
 *
 * 同一仓库上参数完全相同的并发调用共享一个子进程；只读命令另有短时结果缓存。
 * 不设超时：git 自身在远端不可达或凭据缺失时会结束进程，钩子是仓库自身的脚本。
 *
 * @param args - 参数数组，按原样传给 git（不经过 shell）。
 * @param cwd - 工作目录，必须是仓库或其子目录。
 * @param options - 见 {@link GitOptions}；省略时只读命令走缓存。
 * @returns 退出码与输出。
 */
export async function runGitIn(state: GitRuntimeState, args: readonly string[], cwd: string, options: GitOptions = {}): Promise<GitResult> {
	const readOnly = isReadOnly(args);
	const repo = normalizeRepo(cwd);
	/*
	 * 目录所有权被 git 拒绝的仓库不起子进程：这类失败在用户显式授权该目录之前不可能恢复，
	 * 反复调用只会让后台扫描与轮询白白起进程。解除见 `unsafe-repos.ts`。
	 */
	const unsafeFailure = unsafeFailureOf(cwd);
	if (unsafeFailure !== null && options.globalConfigWrite !== true) return { code: -1, stdout: '', stderr: unsafeFailure };
	// 参数用 JSON 序列化：join(' ') 会让 ['a b'] 与 ['a','b'] 撞成同一个键。
	const key = `${repo}\u0000${JSON.stringify(args)}`;
	// 输出随工作区或索引当前内容变化的只读命令，以及自带标准输入的调用，都不进缓存。
	const cacheable = readOnly && !dependsOnWorktree(args) && options.noCache !== true && options.input === undefined;

	if (cacheable) {
		const cached = state.resultCache.get(key);
		if (cached !== undefined && cached.expiresAt > Date.now()) return cached.result;
	}
	/*
	 * 只读命令共享在途子进程，与结果缓存解耦：`status`、`diff`、`ls-files` 的输出随工作区与索引
	 * 当前内容变化，因此不进结果缓存，但仍可复用正在跑的那个进程。客户端中止后重发、刷新与只取
	 * 快照并发时因此只跑一次 git。写命令一律独立执行。
	 */
	if (readOnly && options.input === undefined) {
		const pending = state.inFlightGit.get(key);
		if (pending !== undefined) return pending;
	}

	// 只记录不阻断的调用率诊断：采样，见 checkCallRate。
	checkCallRate(state, args);
	const operation = startOperation(state, repo, kindOf(args));
	/*
	 * 只读命令的首次执行过全局闸门：发现、补齐与同步三处扇出会同时压上数百个 `stat` 与几十个
	 * git，而 libuv 线程池只有 4 个线程。在途复用命中时直接返回，不占额度。写命令不入队：
	 * 它们互不冲突，串行化会让多仓库刷新停摆。
	 */
	const run = async (): Promise<GitResult> => {
		try {
			return await spawnGit(state, args, cwd, options.cancelKey, options.input);
		} finally {
			endOperation(state, repo, operation);
		}
	};
	const task = readOnly ? state.readGate(run) : run();

	// 写操作先失效该仓库的只读缓存：否则「写 → 立刻读」的序列会命中写前缓存。
	// 所有 git 调用都经这里，因此无需在二十余处写操作里各自挂失效。
	if (!readOnly) invalidateRepo(state, repo);

	if (readOnly && options.input === undefined) state.inFlightGit.set(key, task);
	try {
		const result = await task;
		/*
		 * 只读命令按调试、写命令按信息、失败按警告记一条。
		 *
		 * 查询型只读命令的非零退出是正常答案（例如 `config --get` 未配置、`rev-parse --verify`
		 * 目标不存在），不记警告，否则日志里全是「失败」而看不出真正的错误。
		 */
		if (result.code !== 0) noteUnsafeFrom(result.stderr, cwd);
		if (result.code !== 0 && readOnly && isProbeCommand(args)) {
			logDebug('git', `只读查询无结果（退出码 ${String(result.code)}）：git ${describeGitArgs(args)}，仓库 ${repo}`);
		} else if (result.code !== 0) {
			logWarn('git', `git 命令失败（退出码 ${String(result.code)}）：git ${describeGitArgs(args)}，仓库 ${repo}${failureLogTail(result.stderr)}`);
		} else if (readOnly) {
			logTrace('git', `执行只读 git 命令：git ${describeGitArgs(args)}，仓库 ${repo}`);
		} else {
			logInfo('git', `执行写操作 git 命令：git ${describeGitArgs(args)}，仓库 ${repo}`);
		}
		// 只有成功且只读才缓存：失败结果缓存会让瞬时错误固化 200ms。
		// 跳过缓存的调用不写入，也不取用：它读的是当前值，入缓存会把该值再固化 200ms。
		if (cacheable && result.code === 0) setCachedResult(state, key, result);
		// 写命令跑完即通知：非零退出也可能是冲突合并这类已改动仓库的情形。
		// 负退出码表示子进程未能启动，仓库没有被改动，不通知。
		if (!readOnly && result.code >= 0 && options.quietWrite !== true) notifyWrite(state, cwd, writeSurfaceOf(args));
		return result;
	} finally {
		if (readOnly && options.input === undefined) state.inFlightGit.delete(key);
	}
}

/**
 * 执行一条 git 命令，把失败折成可读文本而不抛错。
 *
 * 供一次尝试可失败、失败即结论的调用点使用（分段暂存、冲突解决）。需要区分
 * 「命令不存在」等查询型失败的调用方用 {@link isProbeCommand} 与原始结果。
 *
 * @param args - 参数数组。
 * @param repo - 仓库路径。
 * @returns 失败原因；成功为 null。
 */
export async function runGitAttemptIn(state: GitRuntimeState, args: readonly string[], repo: string): Promise<string | null> {
	try {
		await gitOrThrowIn(state, args, repo);
		return null;
	} catch (error) {
		return errorText(error);
	}
}

/**
 * 启动一个 git 子进程。
 *
 * 不设时长上限：钩子由仓库自身的脚本决定时长，联网命令等不到响应时也不该由插件替用户
 * 判定放弃。挂住的命令由用户手动停止，见 {@link cancelGitOperation}。
 *
 * 请求已中止时直接返回失败：已无人会读这一轮的输出。
 *
 * @param args - 参数数组。
 * @param cwd - 工作目录。
 * @param cancelKey - 可停止的登记键。
 * @param input - 送进标准输入的内容。
 * @returns 子进程结果。
 */
export function spawnGit(state: GitRuntimeState, args: readonly string[], cwd: string, cancelKey?: string, input?: string): Promise<GitResult> {
	const signal = currentAbortSignal();
	if (signal?.aborted === true) return Promise.resolve({ code: -1, stdout: '', stderr: '请求已中止' });
	countSpawnInScope();
	return runCollect({
		command: 'git', args, cwd, env: gitEnvironmentIn(state, isReadOnly(args)),
		...(cancelKey === undefined ? {} : { cancelKey }),
		...(input === undefined ? {} : { input }),
		...(signal === undefined ? {} : { abortSignal: signal }),
	});
}

/**
 * 运行一次 git，非零退出码时抛出携带 stderr 的错误。
 *
 * @param args - 参数数组。
 * @param cwd - 工作目录。
 * @returns 标准输出。
 */
export async function gitOrThrowIn(state: GitRuntimeState, args: readonly string[], cwd: string): Promise<string> {
	const result = await runGitIn(state, args, cwd);
	if (result.code !== 0) {
		/*
		 * 损坏的子模块登记会让整条 status / diff 失败，但仓库本身仍然可用：按忽略子模块
		 * 工作树内部改动的口径重跑一次，其余改动照常读。只在这一类失败上降级，正常仓库的
		 * 取数口径不变。
		 */
		if (isBrokenSubmoduleFailure(result.stderr)) {
			const retried = await runGitIn(state, withIgnoredSubmoduleDirt(args), cwd);
			if (retried.code === 0) {
				logWarn('git', `子模块的模块目录不可用，已按忽略其内部改动重跑：git ${describeGitArgs(args)}，仓库 ${normalizeRepo(cwd)}`);
				return retried.stdout;
			}
		}
		// 走查错误信息，git 的失败原因在 stderr；为空时退回 stdout。
		throw new Error(result.stderr.trim() || result.stdout.trim() || `git ${args[0] ?? ''} 执行失败`);
	}
	return result.stdout;
}

/**
 * 分批执行一条带路径参数的 git 命令，逐批串行。
 *
 * @param repo - 仓库路径。
 * @param argsOf - 由一批路径构造完整参数数组。
 * @param paths - 要传给 git 的路径。
 * @returns 各批标准输出拼接。
 */
export async function gitInPathBatchesIn(
	state: GitRuntimeState,
	repo: string,
	argsOf: (batch: readonly string[]) => string[],
	paths: readonly string[],
): Promise<string> {
	let output = '';
	for (const batch of pathBatches(paths)) output += await gitOrThrowIn(state, argsOf(batch), repo);
	return output;
}

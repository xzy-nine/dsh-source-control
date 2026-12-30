/**
 * 命令分派：并发合并、仓库判定缓存与各命令域的依次尝试。
 */
import { errorText } from '../../shared/error-text.js';
import { logError } from '../log/logger.js';
import { createRefreshScope, runInRefreshScope, type RefreshScope } from '../runtime/refresh-scope.js';
import { recordCommandCost } from '../api/cost.js';
import { badRequestPayload, coalesceKeyOf } from '../api/http.js';
import { COALESCE_TIMEOUT_MS, waitCoalesced } from '../api/coalesce.js';
import type { ApiContext } from '../api/context.js';
import type { AiCommitDeps } from '../ai/ai-deps.js';
import { handleWorkspaceCommand } from '../api/workspace.js';
import { handleStateCommand } from '../api/state.js';
import { handleRepoCommand } from '../api/repos.js';
import { handleGraphCommand } from '../api/graph.js';
import { handleHistoryCommand } from '../api/history.js';
import { handleMiscCommand } from '../api/misc.js';
import { isRepoRoot } from '../git/worktree-branches.js';
import { currentRoutesState } from './state.js';

/**
 * 不要求会话仓库的命令：日志位置、反馈与客户端日志与仓库无关，工作区声明也不带仓库
 * （会话全部隐藏时客户端发的是空声明，`repo` 为空）。
 */
const REPO_FREE_COMMANDS: ReadonlySet<string> = new Set([
	'debugInfo', 'feedbackInfo', 'submitFeedback', 'logEvent', 'setActiveWorkspaces',
	'loadConfig', 'readState', 'writeSettings', 'mergeLegacyEntries',
]);

/**
 * 用户身份命令是否只操作全局配置。
 *
 * 全局配置不依赖仓库；仓库位置（`repo` / `local`）仍要求非空 `repo`。
 *
 * @param command - 命令名。
 * @param msg - 请求体。
 * @returns 无仓库也可执行时为 true。
 */
function isRepoFreeUserDetailCommand(command: string, msg: Record<string, unknown>): boolean {
	if (command !== 'editUserDetails' && command !== 'deleteUserDetails') return false;
	return msg.location === 'global';
}

/*
 * 并发请求合并：同一仓库、同一命令、同一参数的请求同时到达时只执行一轮，其余等它的结果。
 *
 * 多个面板同时打开同一仓库时（多标签页、多窗口），一次写事件会让它们同时重取；不合并的话
 * 每个面板各起一遍 git 与解析。命中缓存的请求很便宜，因此只合并真正可能要取数的命令。
 */

/** 可以合并的只读命令。 */
const COALESCABLE_COMMANDS: ReadonlySet<string> = new Set(['loadCommits', 'loadWorkingTreeSnapshot', 'loadRepoInfo']);

/** 仓库判定缓存的条目上限；超限时先清过期项，仍超限则整表重置。 */
const REPO_PATH_CACHE_LIMIT = 256;

/**
 * 处理一条 API 命令。
 *
 * 每条命令在自己的轮次登记里执行：执行层在 `spawnGit` 里把它加一，汇总直接读它。不用
 * 「按仓库取计数器再算差值」—— 并发轮次的时间窗重叠时会互相把对方的子进程算进来，而单命令
 * 轮次在收尾后才取基线，差值恒为零。
 *
 * @param command - 命令名。
 * @param payload - 命令参数；不是对象时按空参数处理。
 * @param signal - 调用方中止信号；中止时该轮起的子进程与文件系统读一并停下。
 * @param aiDeps - AI 与翻译依赖面；翻译服务可选装载，缺失时相关命令降级。
 * @returns 命令结果载荷。
 */
export async function handleApi(command: string, payload: unknown, signal: AbortSignal, aiDeps?: AiCommitDeps): Promise<Record<string, unknown>> {
	const scope = createRefreshScope(signal);
	return runInRefreshScope(scope, () => handleApiInScope(command, payload, aiDeps, scope));
}

/**
 * 在给定的轮次登记里处理一条 API 命令。
 *
 * @param command - 命令名。
 * @param payload - 命令参数。
 * @param aiDeps - AI 与翻译依赖面。
 * @param scope - 本轮的子进程登记。
 * @returns 命令结果载荷。
 */
async function handleApiInScope(command: string, payload: unknown, aiDeps: AiCommitDeps | undefined, scope: RefreshScope): Promise<Record<string, unknown>> {
	if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return badRequestPayload('请求体不是 JSON 对象');
	const msg = payload as Record<string, unknown>;
	const repo = typeof msg.repo === 'string' ? msg.repo : '';
	// 单条命令只在失败时记日志；成功路径的耗时按「一次刷新」汇总。
	const started = Date.now();
	/**
	 * 客户端给出的轮次编号；0 与缺失都按「未给出」处理。
	 *
	 * 0 与真实轮次 0 无法区分，统一当成没有编号；`refreshId` 缺省时发送的是 0。
	 */
	const refreshIdParam = typeof msg.refreshId === 'number' && msg.refreshId !== 0 ? msg.refreshId : null;
	/** 记下本条命令的耗时。 */
	const recordCost = (): void => { recordCommandCost(command, Date.now() - started, repo, refreshIdParam, scope.spawns); };
	// 日志与反馈与仓库无关：面板未选中仓库时也要能用。
	if (!repo && !REPO_FREE_COMMANDS.has(command) && !isRepoFreeUserDetailCommand(command, msg)) {
		return badRequestPayload('缺少 repo');
	}

	/*
	 * 并发合并：同一键已有请求在飞时直接等它的载荷。
	 *
	 * 只合并能整份复用结果的只读命令；发送本身仍按各自的响应对象进行，因此两个面板都拿到
	 * 完整响应，只是背后只取了一次数。
	 */
	const coalesceKey = COALESCABLE_COMMANDS.has(command) ? coalesceKeyOf(command, repo, msg) : null;
	const routes = currentRoutesState();
	if (coalesceKey !== null) {
		const inFlight = routes.inFlightPayloads.get(coalesceKey);
		if (inFlight !== undefined) {
			const shared = await waitCoalesced(inFlight);
			/*
			 * 等到超时即自己跑一遍：并发的几条都是只读命令，重跑安全，而拿「并发合并超时」
			 * 当结果会让面板把它当成操作失败弹给用户。发起方仍在跑，两者结果进同一份缓存。
			 */
			if (shared !== null) {
				recordCost();
				return shared;
			}
		}
	}

	/** 该请求结果的落定函数；非合并命令为 null。 */
	let settleShared: ((payload: Record<string, unknown>) => void) | null = null;
	if (coalesceKey !== null) {
		let resolveShared: (payload: Record<string, unknown>) => void = () => { /* 先占位，随后覆盖 */ };
		const shared = new Promise<Record<string, unknown>>((resolve) => { resolveShared = resolve; });
		routes.inFlightPayloads.set(coalesceKey, shared);
		const timer = setTimeout(() => {
			routes.inFlightPayloads.delete(coalesceKey);
			resolveShared({ command, error: '并发合并超时' });
		}, COALESCE_TIMEOUT_MS);
		if (typeof timer.unref === 'function') timer.unref();
		settleShared = (payload) => {
			clearTimeout(timer);
			routes.inFlightPayloads.delete(coalesceKey);
			resolveShared(payload);
		};
	}

	const str = (k: string): string => (typeof msg[k] === 'string' ? msg[k] : '');
	const strOrNull = (k: string): string | null => (typeof msg[k] === 'string' ? msg[k] : null);
	const bool = (k: string, dflt = false): boolean => (typeof msg[k] === 'boolean' ? msg[k] : dflt);
	const num = (k: string, dflt = 0): number => (typeof msg[k] === 'number' ? msg[k] : dflt);
	const arr = <T>(k: string): T[] => (Array.isArray(msg[k]) ? (msg[k] as T[]) : []);

	/**
	 * 判定目标路径自身是否为仓库根。
	 *
	 * 只读命令在非仓库路径上必然失败：一次刷新会起五六个必定失败的子进程，日志也被错误填满。
	 * 判据用文件系统，不起子进程；结果按路径缓存，反复判只读一次盘。
	 *
	 * 判据不向上查找：未初始化的子模块目录里没有 `.git`，向上查找会命中外层仓库，把外层仓库的
	 * 分支、HEAD 与提交当成这个目录的事实。命令的目标路径一律是仓库树里的节点路径，即仓库根。
	 *
	 * @param target - 目标路径。
	 * @returns 该路径自身是仓库根时为 true。
	 */
	const isRepoPath = async (target: string): Promise<boolean> => {
		if (target === '') return false;
		const key = target.replace(/[\\/]+$/, '').toLowerCase();
		const cached = routes.repoPathChecks.get(key);
		if (cached !== undefined && cached.expiresAt > Date.now()) return cached.value;
		const value = await isRepoRoot(target);
		// 长会话里工作区路径会不断换：超限时先清掉过期项，仍超限则整表重置。
		if (routes.repoPathChecks.size >= REPO_PATH_CACHE_LIMIT) {
			const now = Date.now();
			for (const [existing, entry] of routes.repoPathChecks) {
				if (entry.expiresAt <= now) routes.repoPathChecks.delete(existing);
			}
			if (routes.repoPathChecks.size >= REPO_PATH_CACHE_LIMIT) routes.repoPathChecks.clear();
		}
		routes.repoPathChecks.set(key, { value, expiresAt: Date.now() + routes.repoPathTtlMs });
		return value;
	};


	/** 本请求最终回投的载荷；命令域同步或异步回投一次。用对象持有，闭包内的赋值对控制流可见。 */
	const state: { answered: Record<string, unknown> | null } = { answered: null };
	const respond = (payload: Record<string, unknown>): void => {
		// 所有命令级失败都经这里回投，因此错误日志只需挂在这一处。
		const error = payload.error;
		const failed = typeof payload.command === 'string' ? payload.command : command;
		if (typeof error === 'string' && error !== '') logError('api', `命令 ${failed} 执行失败：${error}`);
		// 先放行在等的合并请求：它们要的是载荷，与本请求的结果无关。
		settleShared?.(payload);
		state.answered = payload;
	};
	/** 同步回投一条命令结果（无需等待异步操作）。 */
	const respondResultSync = (cmd: string, payload: Record<string, unknown>): void => {
		respond({ command: cmd, ...payload, error: null });
	};
	const respondError = async (cmd: string, fn: () => Promise<unknown>): Promise<void> => {
		respond({ command: cmd, error: await fn() });
	};

	/**
	 * 执行一条工作区操作：成功时把返回值并入响应，失败时以 `error` 回投。
	 *
	 * 与 `respondError` 的区别是后者的函数本身返回错误值；这里的函数返回数据或抛错。
	 *
	 * @param cmd - 命令名，原样回投。
	 * @param fn - 执行体，返回值会并入响应载荷。
	 */
	const respondResult = async (cmd: string, fn: () => Record<string, unknown> | Promise<Record<string, unknown>>): Promise<void> => {
		try {
			respond({ command: cmd, ...(await fn()), error: null });
		} catch (error) {
			respond({ command: cmd, error: errorText(error) });
		}
	};

	/** 各命令域；按声明顺序依次尝试，命中即结束。 */
	const ctx: ApiContext = {
		msg, repo, command, aiDeps, discoverMaxDepth: routes.discoverMaxDepth,
		str, strOrNull, bool, num, arr, isRepoPath,
		respond, respondResultSync, respondError, respondResult,
		sendBadRequest: (message: string) => { respond(badRequestPayload(message)); },
	};
	const domains = [handleWorkspaceCommand, handleStateCommand, handleRepoCommand, handleGraphCommand, handleHistoryCommand, handleMiscCommand];
	for (const handle of domains) {
		if (await handle(ctx)) {
			recordCost();
			return state.answered ?? { command, error: null };
		}
	}
	recordCost();
	// 命令名就是 RPC endpoint：请求体里没有这个字段。
	return badRequestPayload('未知命令: ' + command, 'unknown-command');
}
